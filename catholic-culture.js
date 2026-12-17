const { load } = require('cheerio');

const ORIGIN = 'https://www.catholicculture.org';
const TAGS = new Set(['h1', 'h2', 'p', 'ul', 'ol', 'li', 'hr', 'img', 'a', 'strong', 'b', 'em', 'i', 'br', 'span', 'blockquote', 'sup', 'sub']);
const OMIT = new Set(['script', 'style', 'iframe', 'object', 'embed', 'form', 'input', 'button', 'svg', 'template']);

function sourceUrl(datestring) {
  const match = /^(\d{2})-(\d{2})-(\d{4})$/.exec(datestring);
  if (!match) throw new Error('Invalid date');
  const iso = `${match[3]}-${match[1]}-${match[2]}`;
  const date = new Date(`${iso}T12:00:00Z`);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== iso) {
    throw new Error('Invalid date');
  }
  return `${ORIGIN}/culture/liturgicalyear/calendar/day.cfm?date=${iso}`;
}

function safeUrl(value, base) {
  if (!value) return undefined;
  try {
    const url = new URL(value, base);
    if (['https:', 'http:'].includes(url.protocol) && !url.username && !url.password) {
      return url.href;
    }
  } catch { /* Omit malformed URLs. */ }
}

function extractDay(html, url) {
  const $ = load(html);
  const heading = $('.day_preview h1').first().text().trim();
  const title = $('.day_preview h2').first().text().trim();
  const selected = $('.day_preview h1, .day_preview h2, .content > .relatedcontent ~ p, .content > .relatedcontent ~ ul, .content > .relatedcontent ~ ol, .content > .relatedcontent ~ hr, .content > .relatedcontent ~ img');
  if (!heading || !title || !$('.content > .relatedcontent').length || !selected.filter('p, ul, ol').length) {
    throw new Error('Missing Catholic Culture day content');
  }
  // Return a restricted document tree, never executable publisher HTML.
  function convert(node) {
    if (node.type === 'text') return [node.data];
    const tag = node.name?.toLowerCase();
    if (!tag || OMIT.has(tag)) return [];
    const children = (node.children || []).flatMap(convert);
    if (!TAGS.has(tag)) return children;
    const result = { tag, children };
    if (tag === 'a') result.href = safeUrl(node.attribs.href, url);
    if (tag === 'img') {
      result.src = safeUrl(node.attribs.src, url);
      if (!result.src) return [];
      result.alt = node.attribs.alt || '';
    }
    return [result];
  }
  return { sourceUrl: url, heading, title, content: selected.toArray().flatMap(convert) };
}

// Only follow a saint explicitly linked from a superseded memorial notice.
// Do not guess a previous year or crawl links inside the biography itself.
function memorialLinks(day) {
  const urls = new Set();
  const textOf = (node) => typeof node === 'string'
    ? node : node.children.map(textOf).join('');
  function visit(node) {
    if (typeof node === 'string') return;
    if (node.tag === 'a' && /^(?:Sts?\.?|Saints?|Bl\.?|Blessed)\s+\S/i.test(textOf(node).trim())) {
      try {
        const url = new URL(node.href);
        if (url.origin !== ORIGIN || url.username || url.password ||
            url.pathname !== '/culture/liturgicalyear/calendar/day.cfm') return;
        const id = url.searchParams.get('id')?.trim();
        const date = url.searchParams.get('date');
        let target;
        if (/^[1-9]\d*$/.test(id || '')) {
          target = `${ORIGIN}${url.pathname}?id=${id}`;
        } else if (/^\d{4}-\d{2}-\d{2}$/.test(date || '')) {
          target = sourceUrl(`${date.slice(5, 7)}-${date.slice(8, 10)}-${date.slice(0, 4)}`);
        }
        if (target && target !== day.sourceUrl) urls.add(target);
      } catch { /* Ignore unsupported memorial links. */ }
    }
    node.children.forEach(visit);
  }
  for (const node of day.content) {
    if (node.tag !== 'p') continue;
    const text = textOf(node);
    if (/\b(?:memorial|feast|commemoration)\b/i.test(text) &&
        /\b(?:superseded|replaced|not celebrated|not observed)\b/i.test(text)) visit(node);
  }
  return [...urls].slice(0, 3);
}

function createCatholicCultureService({ fetchPage }) {
  return async (datestring) => {
    const url = sourceUrl(datestring);
    const day = extractDay(await fetchPage(url), url);
    const linkedSaints = await Promise.all(memorialLinks(day).map(async (link) =>
      extractDay(await fetchPage(link), link),
    ));
    return { ...day, linkedSaints };
  };
}

module.exports = { sourceUrl, extractDay, memorialLinks, createCatholicCultureService };
