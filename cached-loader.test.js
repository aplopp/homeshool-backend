const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createCachedLoader } = require('./cached-loader');

test('reuses successful values and keeps dates and resource types separate', async () => {
  const loadCached = createCachedLoader();
  let calls = 0;
  const load = async () => ++calls;
  assert.equal(await loadCached('day-a', 60, load), 1);
  assert.equal(await loadCached('day-a', 60, load), 1);
  assert.equal(await loadCached('day-b', 60, load), 2);
  assert.equal(await loadCached('description-a', 60, load), 3);
});

test('shares concurrent work for a key', async () => {
  const loadCached = createCachedLoader();
  let finish;
  let calls = 0;
  const load = () => {
    calls++;
    return new Promise((resolve) => { finish = resolve; });
  };
  const first = loadCached('day', 60, load);
  const second = loadCached('day', 60, load);
  await Promise.resolve();
  assert.equal(calls, 1);
  finish({ celebrations: [] });
  assert.deepEqual(await first, await second);
});

test('failed shared requests are not cached and can be retried', async () => {
  const loadCached = createCachedLoader();
  let calls = 0;
  const load = () => {
    calls++;
    throw new Error('upstream unavailable');
  };
  const outcomes = await Promise.allSettled([
    loadCached('day', 60, load),
    loadCached('day', 60, load),
  ]);
  assert.equal(calls, 1);
  assert.ok(outcomes.every((outcome) => outcome.status === 'rejected'));
  assert.equal(await loadCached('day', 60, async () => 'recovered'), 'recovered');
});

test('expired entries are fetched again', async () => {
  const loadCached = createCachedLoader();
  let calls = 0;
  const load = async () => ++calls;
  assert.equal(await loadCached('day', 0.01, load), 1);
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(await loadCached('day', 60, load), 2);
});

test('evicts older entries at the configured capacity', async () => {
  const loadCached = createCachedLoader({ maxEntries: 2 });
  await loadCached('a', 60, async () => 'a');
  await loadCached('b', 60, async () => 'b');
  await loadCached('c', 60, async () => 'c');
  assert.equal(await loadCached('b', 60, async () => 'unexpected'), 'b');
  assert.equal(await loadCached('a', 60, async () => 'refetched'), 'refetched');
});

test('caches an empty result without treating it as a miss', async () => {
  const loadCached = createCachedLoader();
  await loadCached('empty', 60, async () => '');
  assert.equal(await loadCached('empty', 60, async () => 'unexpected'), '');
});
