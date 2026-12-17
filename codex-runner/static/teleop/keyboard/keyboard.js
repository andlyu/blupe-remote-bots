// Hold-to-move keys, pressed on the keyboard or on the screen.
(() => {
  'use strict';
  const MOVES = {KeyW: [1, 0, 0], KeyS: [-1, 0, 0], KeyA: [0, 1, 0], KeyD: [0, -1, 0], ArrowUp: [0, 0, 1], ArrowDown: [0, 0, -1]};
  // About the gripper's own axes: x out of its underside, y to its left, z the way it points.
  const TURNS = {KeyI: [0, -1, 0], KeyK: [0, 1, 0], KeyJ: [-1, 0, 0], KeyL: [1, 0, 0], KeyU: [0, 0, -1], KeyO: [0, 0, 1]};
  const GROUPS = [
    ['Move', ['W', 'KeyW', 'forward'], ['S', 'KeyS', 'back'], ['A', 'KeyA', 'left'], ['D', 'KeyD', 'right'], ['↑', 'ArrowUp', 'up'], ['↓', 'ArrowDown', 'down']],
    ['Rotate', ['I', 'KeyI', 'tilt up'], ['K', 'KeyK', 'tilt down'], ['J', 'KeyJ', 'turn left'], ['L', 'KeyL', 'turn right'], ['U', 'KeyU', 'twist left'], ['O', 'KeyO', 'twist right']],
    ['Gripper', ['E', 'KeyE', 'open'], ['Q', 'KeyQ', 'close']],
    ['Other', ['Tab', 'Tab', 'other arm'], ['Esc', 'Escape', 'hold still'], ['H', 'KeyH', 'start pose']]];
  const held = new Set(), caps = {}, box = document.getElementById('keys');
  const draw = () => { for (const code in caps) caps[code].classList.toggle('held', held.has(code)); };

  const drive = Teleop.connect({bar: document.getElementById('driveBar'), onHold: () => { held.clear(); draw(); },
    onState: () => box.classList.toggle('off', !drive?.driving()),
    wish() {
      if (held.has('KeyH')) return {goal: {home: true}};
      const sum = table => [...held].reduce((all, code) => all.map((v, i) => v + (table[code]?.[i] ?? 0)), [0, 0, 0]);
      const opening = held.has('KeyE'), closing = held.has('KeyQ');
      return {move: sum(MOVES), turn: sum(TURNS), grip: opening === closing ? null : opening ? 'open' : 'close'};
    }});
  function press(code) {
    if (code === 'Tab') return drive.setArm(drive.arm === 'left' ? 'right' : 'left');
    if (code === 'Escape') return drive.hold('');
    held.add(code); draw(); drive.sendNow();
  }
  function release(code) { if (held.delete(code)) { draw(); drive.sendNow(); } }

  for (const [title, ...keys] of GROUPS) {
    const group = document.createElement('div'), heading = document.createElement('h2'), row = document.createElement('div');
    heading.textContent = title; row.className = 'keyRow'; group.append(heading, row);
    for (const [label, code, meaning] of keys) {
      const key = caps[code] = document.createElement('button'), cap = document.createElement('kbd'), text = document.createElement('span');
      key.type = 'button'; key.className = 'key'; key.tabIndex = -1; cap.textContent = label; text.textContent = meaning; key.append(cap, text); row.append(key);
      key.onpointerdown = event => { event.preventDefault(); if (event.button || !drive.driving()) return; key.setPointerCapture(event.pointerId); press(code); };
      key.onpointerup = key.onpointercancel = key.onlostpointercapture = () => release(code);
      key.oncontextmenu = event => event.preventDefault();
    }
    box.append(group);
  }
  box.classList.add('off');
  addEventListener('keydown', event => {
    if (!drive.driving() || event.ctrlKey || event.metaKey || event.altKey || !(event.code in caps) || event.code === 'Tab' && event.shiftKey) return;
    event.preventDefault();
    if (!event.repeat) press(event.code);      // after a hold, only a fresh press counts
  });
  addEventListener('keyup', event => release(event.code));
  Teleop.cameras(document.getElementById('cameras'));
})();
