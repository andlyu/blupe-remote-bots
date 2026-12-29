const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const setup = (hash = '') => require('./helpers/past-runs.cjs')('', 'cloud', null, false, hash, false);
const catalogs = c => c.requests.filter(request => request.url.startsWith('/api/run-catalog?'));

test('first history load waits for the live view, then runs once', () => {
  const c = setup();
  c.events['blupe-robot-selected']({detail:'yam-1'});
  assert.equal(c.requests.length, 0);
  assert.equal(c.nodes.get('pastRunsStatus').textContent, 'Loading past runs…');
  c.events['blupe-live-view-ready']();
  assert.equal(catalogs(c).length, 1);
  c.events['blupe-live-view-ready']();
  assert.equal(catalogs(c).length, 1);
});

test('history still loads when the live view never becomes ready', () => {
  const c = setup();
  c.events['blupe-robot-selected']({detail:'yam-1'});
  for (const run of [...c.timers.values()]) run();
  assert.equal(catalogs(c).length, 1);
});

test('a direct link to past runs does not wait', () => {
  const c = setup('#past-runs');
  c.events['blupe-robot-selected']({detail:'yam-1'});
  assert.equal(catalogs(c).length, 1);
});

test('chat history does not hold up status polling', () => {
  const source = fs.readFileSync(path.join(__dirname, '../static/hosted.js'), 'utf8');
  const start = source.slice(source.indexOf('async function start()'), source.indexOf('async function refreshChat()'));
  assert.doesNotMatch(start, /await refreshChat/);
  assert.ok(start.indexOf('selectedCameras(session.cameras') < start.indexOf('blupe-live-view-ready'));
});
