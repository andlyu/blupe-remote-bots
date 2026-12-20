const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync(process.env.YAM_TEST_MEETING_JS || __dirname + '/../static/meeting.js', 'utf8');
const cameras = source.slice(source.indexOf('  let observerFigure,'), source.indexOf('  function viewport()'));

function camera(role, {source = 'video', light = 0, image = false} = {}) {
  const surface = image
    ? {tagName: 'IMG', complete: true, naturalWidth: 640, naturalHeight: 360, light}
    : {tagName: 'CANVAS', dataset: {frameSource: source}, width: 1920, height: 1080, light};
  return {
    dataset: {cameraRole: role},
    surface,
    querySelector: () => surface,
    toggleAttribute: (_, value) => { surface.main = value; },
    contains: () => false,
    append(stop) { stop.parentElement = this; },
  };
}

function harness(figures) {
  const viewer = {dataset: {}, style: {setProperty() {}}, querySelectorAll: () => figures};
  const stop = {};
  let reading, poll;
  const ctx = {
    stop, views: {}, $: () => viewer,
    MutationObserver: class { observe() {} },
    document: {
      querySelector: () => null,
      addEventListener() {},
      createElement: () => ({
        getContext: () => ({
          drawImage: surface => { reading = surface; },
          getImageData: () => ({data: [reading.light, reading.light, reading.light, 255]}),
        }),
      }),
    },
    setInterval: callback => { poll = callback; },
  };
  vm.runInNewContext(cameras + '\nthis.update = updateCameras;', ctx);
  ctx.update();
  return {
    main: () => figures.find(figure => figure.surface.main)?.dataset.cameraRole,
    stop, ctx, poll, replace(next) { figures = next; ctx.update(); },
  };
}

test('Top is the main camera when Observer is absent, starting up, or black', () => {
  const top = camera('top');
  for (const observer of [null, camera('observer', {source: ''}), camera('observer', {light: 16})]) {
    const h = harness([camera('left'), top, ...(observer ? [observer] : [])]);
    assert.equal(h.main(), 'top');
    assert.equal(h.stop.parentElement, top);
  }
});

test('a short blackout leaves Observer in place and a sustained blackout falls back', () => {
  const observer = camera('observer', {light: 110});
  const h = harness([observer, camera('top')]);
  assert.equal(h.main(), 'observer');
  observer.surface.light = 0;
  h.poll(); h.poll();
  assert.equal(h.main(), 'observer');
  observer.surface.light = 30;
  h.poll();
  assert.equal(h.main(), 'observer');
  observer.surface.light = 0;
  h.poll(); h.poll(); h.poll();
  assert.equal(h.main(), 'top');
  observer.surface.light = 30;
  h.poll(); h.poll(); h.poll();
  assert.equal(h.main(), 'observer');
});

test('a bright synchronized placeholder uses Top and a marked dark frame restores Observer', () => {
  const observer = camera('observer', {light:180});
  observer.surface.dataset.cameraAvailable = 'false';
  const top = camera('top');
  const h = harness([observer, top]);
  assert.equal(h.main(), 'top');
  assert.equal(h.stop.parentElement, top);
  observer.surface.light = 2;
  observer.surface.dataset.cameraAvailable = 'true';
  h.poll(); h.poll(); h.poll();
  assert.equal(h.main(), 'observer');
});

test('snapshot loss switches to Top even while the last Observer image remains visible', () => {
  const observer = camera('observer', {image: true, light: 80});
  const h = harness([observer, camera('top')]);
  assert.equal(h.main(), 'observer');
  observer.dataset.cameraOffline = 'true';
  h.poll(); h.poll(); h.poll();
  assert.equal(h.main(), 'top');
  delete observer.dataset.cameraOffline;
  h.poll(); h.poll(); h.poll();
  assert.equal(h.main(), 'observer');
});

test('switching robots resets camera health and a lone Observer remains available', () => {
  const h = harness([camera('observer'), camera('top')]);
  assert.equal(h.main(), 'top');
  h.replace([camera('observer', {source: 'preview', light: 100}), camera('top')]);
  assert.equal(h.main(), 'observer');
  h.replace([camera('observer')]);
  assert.equal(h.main(), 'observer');
});
