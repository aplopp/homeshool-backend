const axios = require('axios');
const { load } = require('cheerio/slim');
const { createCachedLoader } = require('./cached-loader');

const DAY = 24 * 60 * 60;
const SOURCES = [
  { name: 'Vatican News', origin: 'https://www.vaticannews.va' },
  { name: 'My Catholic Life!', origin: 'https://mycatholic.life' },
  { name: 'Franciscan Media', origin: 'https://www.franciscanmedia.org' },
];

function identity(title) {
  return title
    .trim()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/^[a-z]+\s+\d+:\s*/, '')
    .replace(/^(feast|solemnity|memorial) of (the )?/, '')
    .replace(/\b(saints?|sts?|blessed|bl)\.?\s+/g, '')
    .replace(/\s*[—–].*$/, '')
    .replace(
      /,\s*(priest|bishop|pope|virgin|martyr|doctor|abbot|abbess|apostle|deacon|religious|hermit|founder|patron|franciscan|spouse)\b.*$/,
      '',
    )
    .replace(/\([^)]*\)/g, '')
    .replace(/\bcapestrano\b/g, 'capistrano')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/^the /, '');
}

function matches(expected, actual) {
  const name = identity(expected);
  return name.length > 2 && name === identity(actual);
}

function sourceUrl(href, source, article = false) {
  try {
    const url = new URL(href, source.origin);
    if (url.origin !== source.origin || url.username || url.password)
      return null;
    if (article) {
      const valid =
        source.name === 'Vatican News'
          ? /^\/en\/(saints\/\d{2}\/\d{2}\/[^/]+|liturgical-holidays\/[^/]+)\.html$/.test(
              url.pathname,
            )
          : source.name === 'My Catholic Life!'
            ? /^\/saints\/saints-of-the-liturgical-year\/[^/]+\/?$/.test(
                url.pathname,
              )
            : /^\/saint-of-the-day\/[^/]+\/?$/.test(url.pathname);
      if (!valid) return null;
    }
    url.hash = '';
    return url.href;
  } catch {
    return null;
  }
}

async function requestPage(url, source) {
  const response = await axios.get(url, {
    timeout: 8000,
    maxContentLength: 2 * 1024 * 1024,
    maxRedirects: 3,
    responseType: 'text',
    // Only known publishers may be contacted, including after redirects.
    beforeRedirect(options) {
      if (
        options.protocol !== 'https:' ||
        options.hostname !== new URL(source.origin).hostname
      ) {
        throw new Error('Unexpected source redirect');
      }
    },
    validateStatus: (status) =>
      status === 200 || status === 404 || status === 410,
  });
  return {
    status: response.status,
    data: response.data,
    url: response.request?.res?.responseUrl || url,
  };
}

class IncompleteLookup extends Error {
  constructor(result) {
    super('Some article sources could not be checked');
    this.result = result;
  }
}

function createArticleLinkService({
  request = requestPage,
  franciscanDelayMs = 10000,
} = {}) {
  const cached = createCachedLoader({ maxEntries: 128 });
  let franciscanQueue = Promise.resolve();
  let lastFranciscanRequest = 0;

  async function fetchPage(url, source) {
    return cached(`source-page-v1:${url}`, DAY, async () => {
      const run = async () => {
        if (source.name === 'Franciscan Media') {
          const wait = Math.max(
            0,
            lastFranciscanRequest + franciscanDelayMs - Date.now(),
          );
          if (wait) await new Promise((resolve) => setTimeout(resolve, wait));
          lastFranciscanRequest = Date.now();
        }
        const response = await request(url, source);
        if (response.status === 404 || response.status === 410) return null;
        if (response.status !== 200)
          throw new Error('Article source unavailable');
        if (!sourceUrl(response.url || url, source))
          throw new Error('Unexpected article source');
        // Validate before caching so a temporary challenge/login/error page does
        // not poison the cache and make Retry reuse it all day.
        if (url.includes('/wp-json/')) {
          if (!Array.isArray(JSON.parse(response.data)))
            throw new Error('Unexpected search response');
        } else if (url.endsWith('.js')) {
          if (!Number.isFinite(JSON.parse(response.data).totalMatches))
            throw new Error('Unexpected feast index');
        } else {
          const $ = load(response.data);
          const marker =
            source.name === 'Vatican News'
              ? '.content__inner'
              : source.name === 'My Catholic Life!'
                ? '.entry-content'
                : '.elementor-widget-theme-post-content';
          if (!$('h1').length || !$(marker).length)
            throw new Error('Unexpected source page');
        }
        return response;
      };
      if (source.name !== 'Franciscan Media') return run();
      const pending = franciscanQueue.then(run);
      franciscanQueue = pending.catch(() => {});
      return pending;
    });
  }

  async function vaticanCandidates(title, date, source) {
    const [month, day] = date.split('-');
    const dailyUrl = `${source.origin}/en/saints/${month}/${day}.html`;
    const daily = await fetchPage(dailyUrl, source);
    const candidates = [];
    if (daily) {
      const $ = load(daily.data);
      if (!$('h1').text().toLowerCase().includes('saint of the day'))
        throw new Error('Unexpected Vatican calendar');
      $('section.section--isStatic').each((_index, section) => {
        if (matches(title, $(section).find('h2').text())) {
          const href = $(section).find('a.saintReadMore').attr('href');
          if (href) candidates.push(sourceUrl(href, source, true));
        }
      });
    }
    if (candidates.some(Boolean)) return candidates.filter(Boolean);
    // Feast pages are separate from the saint calendar. Match identity, not the
    // year in this publisher's recurring-feast index (which may use a base year).
    const months = [
      Number(month),
      ...Array.from({ length: 12 }, (_value, i) => i + 1).filter(
        (m) => m !== Number(month),
      ),
    ];
    // Movable feasts may be indexed under a different month in the base year.
    // These public indexes are shared/cached across all date lookups.
    for (const indexMonth of months) {
      const feasts = await fetchPage(
        `${source.origin}/en/liturgical-holidays.list.month.${indexMonth}.js`,
        source,
      );
      if (!feasts) continue;
      const data = JSON.parse(feasts.data);
      for (const feast of Object.values(data)) {
        if (typeof feast?.title !== 'string' || !matches(title, feast.title))
          continue;
        if (
          typeof feast.path !== 'string' ||
          !feast.path.startsWith('/content/vaticannews/en/liturgical-holidays/')
        )
          continue;
        candidates.push(
          sourceUrl(
            feast.path.replace('/content/vaticannews', '') + '.html',
            source,
            true,
          ),
        );
      }
      if (candidates.some(Boolean)) break;
    }
    return candidates.filter(Boolean);
  }

  async function candidates(title, date, source) {
    if (source.name === 'Vatican News')
      return vaticanCandidates(title, date, source);
    if (source.name === 'My Catholic Life!') {
      const page = await fetchPage(
        `${source.origin}/saints/saints-of-the-liturgical-year/`,
        source,
      );
      if (!page) return [];
      const $ = load(page.data);
      const anchors = $('.entry-content a[href]');
      if (anchors.length < 20) throw new Error('Unexpected saints index');
      return [
        ...new Set(
          anchors
            .toArray()
            .filter((a) => matches(title, $(a).text()))
            .map((a) => sourceUrl($(a).attr('href'), source, true))
            .filter(Boolean),
        ),
      ];
    }
    const url = `${source.origin}/wp-json/wp/v2/search?search=${encodeURIComponent(identity(title))}&per_page=10`;
    const page = await fetchPage(url, source);
    if (!page) return [];
    const results = JSON.parse(page.data);
    if (!Array.isArray(results))
      throw new Error('Unexpected saint search results');
    return results
      .filter(
        (item) =>
          typeof item.title === 'string' &&
          matches(title, load(item.title).text()),
      )
      .map((item) => sourceUrl(item.url, source, true))
      .filter(Boolean);
  }

  async function findArticle(title, date, source) {
    const urls = await candidates(title, date, source);
    for (const url of urls.slice(0, 3)) {
      const page = await fetchPage(url, source);
      if (!page) continue;
      const $ = load(page.data);
      const body =
        source.name === 'Vatican News'
          ? $('.section__content')
          : source.name === 'My Catholic Life!'
            ? $('.entry-content')
            : $('.elementor-widget-theme-post-content');
      // A successful status alone can be a soft 404, generic index or wrong saint.
      if (
        !matches(title, $('h1').first().text()) ||
        body.text().trim().length < 100
      )
        continue;
      const verifiedUrl = sourceUrl(page.url || url, source, true);
      if (verifiedUrl) return { source: source.name, url: verifiedUrl };
    }
    return null;
  }

  async function getLinks(date, celebrations) {
    try {
      return await cached(
        `article-links-v1:${date}:${JSON.stringify(celebrations.map((c) => c.title))}`,
        DAY,
        async () => {
          let partial = false;
          const groups = await Promise.all(
            celebrations.map(async (celebration) => {
              if (celebration.rank === 'weekday')
                return { title: celebration.title, links: [] };
              const checks = await Promise.allSettled(
                SOURCES.map((source) =>
                  findArticle(celebration.title, date, source),
                ),
              );
              for (let i = 0; i < checks.length; i++) {
                if (checks[i].status === 'rejected') {
                  partial = true;
                  // Do not log HTML, request configuration or query contents.
                  console.warn(
                    `Liturgical article lookup failed: ${SOURCES[i].name}`,
                  );
                }
              }
              return {
                title: celebration.title,
                links: checks.flatMap((check) =>
                  check.status === 'fulfilled' && check.value
                    ? [check.value]
                    : [],
                ),
              };
            }),
          );
          const result = { celebrations: groups, partial };
          // Preserve successful source-page caches, but let an incomplete lookup retry.
          if (partial) throw new IncompleteLookup(result);
          return result;
        },
      );
    } catch (error) {
      if (error instanceof IncompleteLookup) return error.result;
      throw error;
    }
  }
  return { getLinks };
}

module.exports = { createArticleLinkService, identity, matches, sourceUrl };
