// The Drag site: a see-through gripper is the target, and the real arm goes where it is put.
(() => {
  'use strict';
  const SETTLE_MS = 750;       // an answer about an earlier target can be this late; drive.js holds the arm beyond it
  const GRIP_MS = 1500;        // a gripper that has not moved for this long has closed on something
  const NAMES = {move: 'Drag to move it along the table.', up: 'Drag to raise or lower it.', x: 'Drag to turn it left or right.', y: 'Drag to tilt it up or down.', z: 'Drag to twist it.'};
  const $ = id => document.getElementById(id), canvas = $('view');
  const buttons = {open: $('open'), close: $('close'), home: $('home'), here: $('here')};

  // `placed` is false while the target simply sits on the real gripper.
  const target = {position: new THREE.Vector3(), quaternion: new THREE.Quaternion(), open: 1}, real = {position: new THREE.Vector3(), quaternion: new THREE.Quaternion(), open: 1};
  let view = null, drive = null, seated = false, placed = false, box = null;
  let goal = null, goalAt = 0, grip = null, gripAt = 0, gripSeen = 0, dragging = false, words = '', asked = 0, flat = false;

  const say = text => { words = text; };
  const round = v => Math.round(v * 1e5) / 1e5;
  const ready = () => Boolean(seated && drive?.driving());

  function wish() {
    if (goal) return {goal: goal === 'home' ? {home: true} : {...goal, gripper: grip == null ? null : grip}};
    if (grip != null) return {grip: grip ? 'open' : 'close'};
    return {};
  }
  function aimAt(position, quaternion) {
    if (!ready()) return;
    position.toArray().forEach((v, i) => position.setComponent(i, box ? Math.min(Math.max(v, box[i][0]), box[i][1]) : v));
    target.position.copy(position); target.quaternion.copy(quaternion).normalize(); placed = true;
    const m = new THREE.Matrix4().makeRotationFromQuaternion(target.quaternion).elements;
    goal = {position: target.position.toArray().map(round), facing: [m[0], m[4], m[8], m[1], m[5], m[9], m[2], m[6], m[10]].map(round)};
    goalAt = performance.now(); say('The arm is following.'); draw();
  }
  function setGrip(open) {
    if (!ready()) return;
    grip = open; gripSeen = real.open; gripAt = 0; asked = performance.now(); target.open = open;
    if (!goal) say(open ? 'The gripper is opening.' : 'The gripper is closing.');
    draw();
  }
  function goHome() {
    if (!ready()) return;
    view?.release(); dragging = false; goal = 'home'; goalAt = performance.now(); placed = false; say('The arm is going back to its start pose.'); draw();
  }
  /** Want nothing, and put the target back onto the real gripper. */
  function drop() { view?.release(); goal = grip = null; dragging = placed = false; say(''); draw(); }

  function onState(state) {
    const robot = state.robot || {}, now = performance.now();
    if (robot.joints) view?.setPose(robot.joints, robot.grippers);
    if (!drive) return;
    const mine = drive.driving() && robot.arm === drive.arm && robot.tip_m && robot.facing;       // just after a change of arm this is still the other one
    if (!mine) { seated = false; draw(); return; }
    real.position.fromArray(robot.tip_m); real.open = robot.gripper ?? real.open;
    const f = robot.facing; real.quaternion.setFromRotationMatrix(new THREE.Matrix4().set(f[0], f[1], f[2], 0, f[3], f[4], f[5], 0, f[6], f[7], f[8], 0, 0, 0, 0, 1));
    box = robot.box_m || box;
    if (!seated) { seated = true; placed = false; target.open = real.open; }
    if (goal && !dragging && now - goalAt > SETTLE_MS && (robot.going === 'arrived' || robot.going === 'stuck')) {
      say(robot.going === 'stuck' ? 'This is as close as the arm can get.' : goal === 'home' ? 'The arm is back at its start pose.' : 'The arm is there.');
      goal = null;
    }
    if (grip != null) {
      if (Math.abs(real.open - gripSeen) > .01 || (goal && !gripAt)) { gripSeen = real.open; gripAt = now; }
      const done = Math.abs(real.open - grip) < .02, still = !goal && now - Math.max(gripAt, asked) > GRIP_MS;
      if (done || still) {
        if (!goal && !/there|close as|back at/.test(words)) say(done ? (grip ? 'The gripper is open.' : 'The gripper is closed.') : grip ? 'The gripper is as open as it can get.' : 'The gripper is closed on something.');
        grip = null;
      }
    }
    if (!placed) { target.position.copy(real.position); target.quaternion.copy(real.quaternion); }
    if (grip == null) target.open = real.open;
    draw();
  }

  function draw() {
    const on = ready();
    view?.setArm(drive?.driving() ? drive.arm : null, on ? box : null);
    view?.setTarget(on ? target : null);
    view?.showArea(on && dragging);
    for (const b of [buttons.open, buttons.close, buttons.home]) b.disabled = !on;
    buttons.here.disabled = !(on && (goal || grip != null));
    const text = on ? words || (flat ? '' : 'Drag the blue gripper. The arm follows.') : flat || drive?.driving() ? '' : 'Start driving to get a blue gripper you can drag.';
    if ($('follow').textContent !== text) $('follow').textContent = text;
    const far = on && placed && goal ? Math.round(real.position.distanceTo(target.position) * 100) : 0;
    const left = far ? `${far} cm to go` : ''; if ($('left').textContent !== left) $('left').textContent = left;
  }

  buttons.open.onclick = () => setGrip(1);
  buttons.close.onclick = () => setGrip(0);
  buttons.home.onclick = goHome;
  buttons.here.onclick = () => drive.hold('');

  // The same moves from the keyboard, while the 3D view has the focus.
  const STEP = .01, TURN = Math.PI / 36;
  canvas.addEventListener('keydown', event => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key === 'Escape') { if (drive.driving()) drive.hold(''); return; }
    const key = {ArrowUp: [1, 0, 0], ArrowDown: [-1, 0, 0], ArrowLeft: [0, 1, 0], ArrowRight: [0, -1, 0], PageUp: [0, 0, 1], PageDown: [0, 0, -1]}[event.key];
    if (!key) return;
    event.preventDefault(); if (!ready() || dragging) return;
    const position = target.position.clone(), quaternion = target.quaternion.clone();
    if (event.shiftKey) {       // turn towards that side of the screen, tilt up or down, or twist about the way it points
      const [tilt, turn, twist] = key, up = new THREE.Vector3(0, 0, 1), points = up.clone().applyQuaternion(quaternion), [x, y] = view.ahead();
      const level = points.clone().cross(up); if (level.length() < .05) level.set(0, -1, 0).applyQuaternion(quaternion);
      const axis = twist ? points : tilt ? level.normalize() : up, by = twist || tilt || turn * (points.x * x + points.y * y < 0 ? -1 : 1);
      quaternion.premultiply(new THREE.Quaternion().setFromAxisAngle(axis, by * TURN));
    } else { const [x, y] = view.ahead(), [ahead, left, up] = key; position.add(new THREE.Vector3(ahead * x - left * y, ahead * y + left * x, up).multiplyScalar(STEP)); }
    aimAt(position, quaternion);
  });

  $('reset').onclick = () => view?.reset();
  const noView = text => { canvas.hidden = $('reset').hidden = true; $('noView').textContent = text; $('noView').hidden = false; $('howTo').hidden = flat = true; view = null; draw(); };
  async function start3D() {
    let ok = false;
    try { const trial = document.createElement('canvas').getContext('webgl2'); ok = Boolean(trial); trial?.getExtension('WEBGL_lose_context')?.loseContext(); } catch { /* no 3D */ }
    if (!ok) return noView('This browser cannot show 3D, so there is nothing to drag here. Try another browser, or use Keyboard or Numbers instead.');
    try {
      const answer = await fetch('/static/teleop/drag/arms.bin'); if (!answer.ok) throw new Error('missing');
      view = DragView.create(canvas, await answer.arrayBuffer(), {
        onGrab: name => { dragging = true; say(NAMES[name]); draw(); },
        onMove: aimAt,
        onDrop: moved => { dragging = false; if (moved) say('The arm is on its way.'); else if (goal) say('The arm is following.'); else say(''); draw(); },
        onHover: name => { $('hint').textContent = ready() && NAMES[name] || ''; }
      });
      canvas.setAttribute('aria-busy', 'false');
      if (drive) onState(drive.state);
    } catch { noView('The 3D view did not load. Reload the page to try again.'); }
  }

  Teleop.cameras($('cameras'), ['observer', 'left', 'top', 'right']);
  drive = Teleop.connect({bar: $('bar'), wish, onHold: drop, onState});
  draw(); start3D();
})();
