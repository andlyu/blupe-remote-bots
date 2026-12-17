// Tilt, turn and twist in degrees, to and from the `facing` matrix in docs/teleop-sites.md.
// Tilt: 0 level, 90 straight up, -90 straight down. Turn: 0 forward, positive left.
// Twist: about the way the gripper points, positive clockwise seen from behind it.
(() => {
  'use strict';
  const DEGREE = Math.PI / 180, STRAIGHT = 1;   // within this many degrees of straight up or down, turn and twist blur
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const half = degrees => { const d = ((degrees % 360) + 360) % 360; return d > 180 ? d - 360 : d; };   // over -180, up to 180

  /** The gripper's three axes in the room before any twist: out of its underside, to its left, the way it points. */
  function untwisted(tilt, turn) {
    const st = Math.sin(tilt * DEGREE), ct = Math.cos(tilt * DEGREE), su = Math.sin(turn * DEGREE), cu = Math.cos(turn * DEGREE);
    return [[st * cu, st * su, -ct], [-su, cu, 0], [ct * cu, ct * su, st]];
  }
  function toFacing({tilt, turn, twist}) {
    const [x, y, z] = untwisted(tilt, turn), s = Math.sin(twist * DEGREE), c = Math.cos(twist * DEGREE);
    return [0, 1, 2].flatMap(i => [c * x[i] + s * y[i], c * y[i] - s * x[i], z[i]]);
  }
  /** Straight up or down, many pairs of turn and twist mean the same; `turn` picks the pair, so numbers do not jump. */
  function fromFacing(facing, turn = 0) {
    const x = [facing[0], facing[3], facing[6]], z = [facing[2], facing[5], facing[8]];
    let tilt = Math.atan2(z[2], Math.hypot(z[0], z[1])) / DEGREE;
    if (90 - Math.abs(tilt) < STRAIGHT) tilt = 90 * Math.sign(tilt);
    else turn = Math.atan2(z[1], z[0]) / DEGREE;
    const [below, left] = untwisted(tilt, turn);
    return {tilt, turn: half(turn), twist: half(Math.atan2(dot(x, left), dot(x, below)) / DEGREE)};
  }
  /** Degrees between two facings. */
  function apart(a, b) {
    const gap = Math.hypot(...a.map((v, i) => v - b[i]));   // 2·√2·sin(angle / 2)
    return 2 * Math.asin(Math.min(1, gap / Math.sqrt(8))) / DEGREE;
  }
  globalThis.TeleopAngles = {toFacing, fromFacing, apart, half};
})();
