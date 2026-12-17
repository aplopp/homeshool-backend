const assert = require('node:assert/strict');
const test = require('node:test');
const { extractDay, sourceUrl, createCatholicCultureService } = require('./catholic-culture');

const url = sourceUrl('12-06-2025');
const fixture = `<nav>Unrelated navigation</nav><div class="content">
<div class="day_preview"><h1>Advent: December 6th</h1><h2>St. Nicholas</h2></div>
<p>Before related content</p>
<div class="relatedcontent"><h2>Mass readings</h2><p>Excluded prayers</p></div>
<div>Excluded wrapper</div><p onclick="alert(1)">Biography <b>bold</b>
<a href="/culture/example">Read more</a><a href="javascript:alert(1)">Unsafe link</a>
<script>alert(1)</script><iframe src="https://evil.example"></iframe></p>
<hr><img src="/saint.jpg" onerror="alert(1)"><ul><li>Activity</li></ul><ol><li>Ordered</li></ol>
<img src="javascript:alert(1)"><div><p>Nested, not a sibling</p></div></div>`;

test('extracts only requested selectors in order, preserving safe formatting and URLs', () => {
  const day = extractDay(fixture, url);
  assert.equal(day.sourceUrl, url);
  assert.equal(day.title, 'St. Nicholas');
  assert.deepEqual(day.content.map((node) => node.tag), ['h1', 'h2', 'p', 'hr', 'img', 'ul', 'ol']);
  const serialized = JSON.stringify(day.content);
  for (const excluded of ['Before related', 'Excluded', 'Nested,', 'onclick', 'onerror', 'javascript:', 'script', 'iframe', 'alert(1)']) {
    assert.ok(!serialized.includes(excluded), excluded);
  }
  assert.ok(serialized.includes('https://www.catholicculture.org/culture/example'));
  assert.ok(serialized.includes('https://www.catholicculture.org/saint.jpg'));
});

test('missing or challenge pages fail rather than returning empty content', () => {
  for (const html of ['', '<h1>Access denied</h1>', fixture.replace('class="relatedcontent"', 'class="other"')]) {
    assert.throws(() => extractDay(html, url), /Missing/);
  }
});

test('uses the selected date and only requests Catholic Culture', async () => {
  const urls = [];
  const loadDay = createCatholicCultureService({ fetchPage: async (url) => { urls.push(url); return fixture; } });
  await loadDay('12-06-2025');
  await loadDay('01-02-2026');
  assert.deepEqual(urls, [url, 'https://www.catholicculture.org/culture/liturgicalyear/calendar/day.cfm?date=2026-01-02']);
  for (const date of ['02-30-2026', '13-01-2026', '2025-12-06', 'bad']) {
    await assert.rejects(loadDay(date), /Invalid date/);
  }
  assert.equal(urls.length, 2);
});

test('follows the superseded memorial link to retrieve the missing St. Nicholas biography', async () => {
  const sunday = `<div class="content"><div class="day_preview"><h1>Advent: December 6th</h1><h2>Second Sunday of Advent</h2></div><div class="relatedcontent"></div><p>Today's usual Optional Memorial of <a href="day.cfm?id=341">St. Nicholas</a> is superseded by the Sunday Liturgy.</p></div>`;
  const requests = [];
  const getDay = createCatholicCultureService({ fetchPage: async (url) => {
    requests.push(url);
    return url.includes('id=341') ? fixture : sunday;
  } });
  const day = await getDay('12-06-2026');
  assert.equal(day.linkedSaints?.length, 1, 'St. Nicholas biography must be available instead of the empty state');
  assert.equal(day.linkedSaints[0].title, 'St. Nicholas');
  assert.deepEqual(requests, [sourceUrl('12-06-2026'), 'https://www.catholicculture.org/culture/liturgicalyear/calendar/day.cfm?id=341']);
});

test('memorial lookups ignore unrelated and unsafe links and deduplicate safe targets', async () => {
  const { memorialLinks } = require('./catholic-culture');
  const notice = (links) => `<div class="content"><div class="day_preview"><h1>Advent</h1><h2>Sunday</h2></div><div class="relatedcontent"></div><p>Today's Optional Memorial is superseded. ${links}</p><p>Other article: <a href="day.cfm?id=123">St. Unrelated</a></p></div>`;
  const html = notice([
    '<a href="day.cfm?id=341">St. Nicholas</a>',
    '<a href="day.cfm?id=341 ">St. Nicholas</a>',
    '<a href="day.cfm?date=2025-12-06">St. Nicholas</a>',
    '<a href="day.cfm?date=2026-12-06">St. Nicholas</a>',
    '<a href="day.cfm?date=2025-02-30">St. Invalid</a>',
    '<a href="https://evil.example/day.cfm?id=4">St. External</a>',
    '<a href="https://user:pass@www.catholicculture.org/culture/liturgicalyear/calendar/day.cfm?id=4">St. Credentials</a>',
    '<a href="/other?id=4">St. Wrong path</a>',
    '<a href="day.cfm?id=4">Station Church</a>',
    '<a href="javascript:alert(1)">St. Unsafe</a>',
  ].join(' '));
  assert.deepEqual(memorialLinks(extractDay(html, sourceUrl('12-06-2026'))), [
    'https://www.catholicculture.org/culture/liturgicalyear/calendar/day.cfm?id=341',
    sourceUrl('12-06-2025'),
  ]);
});

test('linked lookup failures remain errors and can be retried; linked pages are not crawled recursively', async () => {
  const sunday = `<div class="content"><div class="day_preview"><h1>Advent</h1><h2>Sunday</h2></div><div class="relatedcontent"></div><p>Optional Memorial of <a href="day.cfm?id=341">St. Nicholas</a> is superseded.</p></div>`;
  let fail = true;
  const urls = [];
  const getDay = createCatholicCultureService({ fetchPage: async (url) => {
    urls.push(url);
    if (!url.includes('id=')) return sunday;
    if (fail) throw new Error('Linked page unavailable');
    return sunday.replace('id=341', 'id=999');
  } });
  await assert.rejects(getDay('12-06-2026'), /Linked page unavailable/);
  fail = false;
  const day = await getDay('12-06-2026');
  assert.equal(day.linkedSaints.length, 1);
  assert.equal(urls.length, 4);
  assert.ok(!urls.some((url) => url.includes('id=999')));
});
