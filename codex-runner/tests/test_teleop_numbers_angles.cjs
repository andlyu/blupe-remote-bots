// Run with: node --test tests/test_teleop_numbers_angles.cjs
const test = require('node:test'), assert = require('node:assert/strict');
require('../static/teleop/numbers/angles.js');
const {toFacing, fromFacing, apart, half} = globalThis.TeleopAngles;

let seed = 7;
const random = (low, high) => { seed = (seed * 48271) % 2147483647; return low + (high - low) * seed / 2147483647; };
const near = (a, b, within, what) => assert.ok(Math.abs(a - b) < within, `${what}: ${a} is not ${b}`);
const same = (a, b, within = 1e-9) => a.forEach((v, i) => near(v, b[i], within, `number ${i}`));
const column = (m, i) => [m[i], m[i + 3], m[i + 6]];
const dot = (a, b) => a.reduce((sum, v, i) => sum + v * b[i], 0);
const times = (a, b) => [0, 1, 2].flatMap(r => [0, 1, 2].map(c => dot(a.slice(3 * r, 3 * r + 3), column(b, c))));
const about = (axis, degrees) => {
  const s = Math.sin(degrees * Math.PI / 180), c = Math.cos(degrees * Math.PI / 180);
  return {x: [1, 0, 0, 0, c, -s, 0, s, c], y: [c, 0, s, 0, 1, 0, -s, 0, c], z: [c, -s, 0, s, c, 0, 0, 0, 1]}[axis];
};
const LEVEL = [0, 0, 1, 0, 1, 0, -1, 0, 0];

test('known directions', () => {
  same(toFacing({tilt: 0, turn: 0, twist: 0}), LEVEL);
  same(column(toFacing({tilt: 90, turn: 0, twist: 0}), 2), [0, 0, 1]);
  same(column(toFacing({tilt: -90, turn: 0, twist: 0}), 2), [0, 0, -1]);
  same(column(toFacing({tilt: 0, turn: 90, twist: 0}), 2), [0, 1, 0]);
  same(column(toFacing({tilt: 0, turn: 0, twist: 90}), 0), [0, 1, 0]);   // the underside swings to the left
});

test('equals turning, tilting and twisting one after another', () => {
  for (let i = 0; i < 5000; i++) {
    const tilt = random(-90, 90), turn = random(-180, 180), twist = random(-180, 180);
    same(toFacing({tilt, turn, twist}), times(times(times(about('z', turn), about('y', -tilt)), LEVEL), about('z', twist)));
  }
});

test('angles survive the trip to a matrix and back', () => {
  for (let i = 0; i < 20000; i++) {
    const was = {tilt: random(-88.9, 88.9), turn: random(-180, 180), twist: random(-180, 180)}, now = fromFacing(toFacing(was), random(-180, 180));
    for (const name of ['tilt', 'turn', 'twist']) near(half(now[name] - was[name]), 0, 1e-6, name);
  }
});

test('any matrix survives the trip to angles and back', () => {
  for (let i = 0; i < 20000; i++) {
    const m = times(times(about('z', random(-180, 180)), about('x', random(-180, 180))), about('y', random(-180, 180)));
    assert.ok(apart(m, toFacing(fromFacing(m, random(-180, 180)))) < (90 - Math.abs(Math.asin(m[8]) * 180 / Math.PI) < 1 ? 1.001 : 1e-5));
  }
});

test('straight up and down keep the turn they are given, exactly', () => {
  for (const tilt of [90, -90]) for (let i = 0; i < 2000; i++) {
    const was = {tilt, turn: random(-180, 180), twist: random(-180, 180)}, now = fromFacing(toFacing(was), was.turn);
    assert.equal(now.tilt, tilt); near(half(now.turn - was.turn), 0, 1e-9, 'turn'); near(half(now.twist - was.twist), 0, 1e-6, 'twist');
    assert.ok(apart(toFacing(was), toFacing(fromFacing(toFacing(was)))) < 1e-5);   // no turn given: other numbers, same facing
  }
});

test('a small wobble while pointing straight down does not make the numbers jump', () => {
  const down = toFacing({tilt: -90, turn: 40, twist: 10});
  for (let i = 0; i < 2000; i++) {
    const now = fromFacing(times(times(about('x', random(-.5, .5)), about('y', random(-.5, .5))), down), 40);
    assert.equal(now.tilt, -90); assert.equal(now.turn, 40); near(now.twist, 10, 1, 'twist');
  }
});

test('angle between two facings', () => {
  for (let i = 0; i < 2000; i++) { const by = random(0, 180); near(apart(LEVEL, times(LEVEL, about('z', by))), by, 1e-5, 'apart'); }
});
