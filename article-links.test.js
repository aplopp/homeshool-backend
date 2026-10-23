const assert = require('node:assert/strict');
const { test } = require('node:test');
const {
  createArticleLinkService,
  matches,
  sourceUrl,
} = require('./article-links');

const title = 'Saint John of Capistrano, Priest';
const celebration = { title, rank: 'optional memorial' };
const date = '10-23-2026';
const articleText = 'Reference material about the named celebration. '.repeat(
  4,
);
const urls = {
  vatican: 'https://www.vaticannews.va/en/saints/10/23/john.html',
  mcl: 'https://mycatholic.life/saints/saints-of-the-liturgical-year/john/',
  franciscan: 'https://www.franciscanmedia.org/saint-of-the-day/john/',
};
function article(name = title) {
  return `<h1>${name}</h1><div class="content__inner"><div class="section__content entry-content elementor-widget-theme-post-content">${articleText}</div></div>`;
}
function makeRequest(overrides = {}) {
  const calls = [];
  const request = async (url) => {
    calls.push(url);
    if (overrides[url]) return overrides[url](url);
    let data;
    if (Object.values(urls).includes(url)) data = article();
    else if (url.includes('/saints/10/23.html')) {
      data = `<h1>Saint of the day</h1><div class="content__inner"><section class="section--isStatic"><h2>St. John of Capestrano, Franciscan</h2><a class="saintReadMore" href="${urls.vatican}">Read all</a></section></div>`;
    } else if (url.endsWith('/saints-of-the-liturgical-year/')) {
      data = `<h1>Saints</h1><div class="entry-content"><a href="${urls.mcl}">October 23: Saint John of Capistrano, Priest—Optional Memorial</a>${'<a href="#">Other</a>'.repeat(20)}</div>`;
    } else if (url.includes('/wp-json/'))
      data = JSON.stringify([
        { title: 'Saint John of Capistrano', url: urls.franciscan },
      ]);
    else if (url.includes('.list.month.')) data = '{"totalMatches":0}';
    else throw new Error(`Unexpected test URL: ${url}`);
    return { status: 200, data, url };
  };
  return { request, calls };
}
const service = (request) =>
  createArticleLinkService({ request, franciscanDelayMs: 0 });

test('returns verified articles in source priority and shares/caches pending work', async () => {
  const { request, calls } = makeRequest();
  const links = service(request);
  const [first, second] = await Promise.all([
    links.getLinks(date, [celebration]),
    links.getLinks(date, [celebration]),
  ]);
  assert.deepEqual(first, second);
  assert.equal(first.partial, false);
  assert.deepEqual(
    first.celebrations[0].links.map((link) => link.source),
    ['Vatican News', 'My Catholic Life!', 'Franciscan Media'],
  );
  assert.equal(new Set(calls).size, calls.length);
  const count = calls.length;
  await links.getLinks(date, [celebration]);
  assert.equal(calls.length, count);
});

test('omits calendar-only entries, missing articles, and mismatched successful pages', async () => {
  const { request } = makeRequest({
    'https://www.vaticannews.va/en/saints/10/23.html': async (url) => ({
      status: 200,
      url,
      data: '<h1>Saint of the day</h1><div class="content__inner"><section class="section--isStatic"><h2>St. John of Capestrano</h2></section></div>',
    }),
    [urls.mcl]: async (url) => ({ status: 404, url }),
    [urls.franciscan]: async (url) => ({
      status: 200,
      url,
      data: article('Saint John the Baptist'),
    }),
  });
  const result = await service(request).getLinks(date, [celebration]);
  assert.deepEqual(result, {
    celebrations: [{ title, links: [] }],
    partial: false,
  });
});

test('one failed source preserves other links and can be retried without refetching successes', async () => {
  let unavailable = true;
  const index = 'https://mycatholic.life/saints/saints-of-the-liturgical-year/';
  const normal = makeRequest();
  const { request, calls } = makeRequest({
    [index]: async (url) => {
      if (unavailable) throw new Error('timeout');
      return normal.request(url);
    },
  });
  const links = service(request);
  const partial = await links.getLinks(date, [celebration]);
  assert.equal(partial.partial, true);
  assert.equal(partial.celebrations[0].links.length, 2);
  unavailable = false;
  const complete = await links.getLinks(date, [celebration]);
  assert.equal(complete.partial, false);
  assert.equal(complete.celebrations[0].links.length, 3);
  assert.equal(calls.filter((url) => url === urls.vatican).length, 1);
  assert.equal(calls.filter((url) => url === index).length, 2);
});

test('malformed HTTP 200 pages do not poison caches or appear as links', async () => {
  let challenge = true;
  const normal = makeRequest();
  const { request } = makeRequest({
    [urls.mcl]: async (url) =>
      challenge
        ? { status: 200, url, data: '<h1>Please sign in</h1>' }
        : normal.request(url),
  });
  const links = service(request);
  const first = await links.getLinks(date, [celebration]);
  assert.equal(first.partial, true);
  assert.ok(
    !first.celebrations[0].links.some(
      (link) => link.source === 'My Catholic Life!',
    ),
  );
  challenge = false;
  assert.equal(
    (await links.getLinks(date, [celebration])).celebrations[0].links.length,
    3,
  );
});

test('matches punctuation and known spelling variants without confusing different saints', () => {
  assert.ok(
    matches(
      title,
      ' St. John of Capestrano, Franciscan, Patron of Military Chaplains ',
    ),
  );
  assert.ok(
    matches(
      'Nativity of the Blessed Virgin Mary',
      'Feast of the Nativity of the Blessed Virgin Mary',
    ),
  );
  assert.ok(!matches('Saint John', 'Saint John the Baptist'));
  assert.ok(!matches('Saint John Paul II', 'Saint John XXIII'));
  assert.ok(!matches('Saint Stephen', 'Saint Stephen of Hungary'));
});

test('rejects untrusted URLs and generic calendar pages as article links', () => {
  const source = { name: 'Vatican News', origin: 'https://www.vaticannews.va' };
  for (const url of [
    'javascript:alert(1)',
    'https://evil.example/saint.html',
    'http://www.vaticannews.va/en/saints/10/23/john.html',
    'https://www.vaticannews.va/en/saints/10/23.html',
    'https://user:password@www.vaticannews.va/en/saints/10/23/john.html',
  ]) {
    assert.equal(sourceUrl(url, source, true), null);
  }
});

test('ordinary weekdays do not trigger unrelated saint lookups', async () => {
  const result = await service(() =>
    assert.fail('weekday should not fetch'),
  ).getLinks(date, [{ title: 'Friday of Ordinary Time', rank: 'weekday' }]);
  assert.deepEqual(result, {
    celebrations: [{ title: 'Friday of Ordinary Time', links: [] }],
    partial: false,
  });
});

test('finds feast articles separately from the daily saint list', async () => {
  const feastTitle = 'Nativity of the Blessed Virgin Mary';
  const path = '/en/liturgical-holidays/nativity-of-mary.html';
  const result = await service(async (url) => {
    if (url.includes('/saints/09/08.html'))
      return {
        status: 200,
        url,
        data: '<h1>Saint of the day</h1><div class="content__inner"></div>',
      };
    if (url.endsWith('.list.month.9.js'))
      return {
        status: 200,
        url,
        data: JSON.stringify({
          totalMatches: 1,
          feast: {
            title: 'Feast of the Nativity of the Blessed Virgin Mary',
            path: '/content/vaticannews' + path.replace('.html', ''),
            date: '2020-09-08T00:00:00Z',
          },
        }),
      };
    if (url.endsWith(path))
      return { status: 200, url, data: article(feastTitle) };
    return { status: 404, url };
  }).getLinks('09-08-2026', [{ title: feastTitle, rank: 'feast' }]);
  assert.equal(result.partial, false);
  assert.deepEqual(result.celebrations[0].links, [
    { source: 'Vatican News', url: 'https://www.vaticannews.va' + path },
  ]);
});
