// The Numbers site: type where each gripper should be, press Go. See docs/teleop-sites.md.
// Both arms are on the page; the robot moves one at a time, so Go moves the left one first, then the right.
(() => {
  'use strict';
  const {toFacing, fromFacing, apart, half} = TeleopAngles, $ = id => document.getElementById(id);
  const round = (value, places) => Number(value.toFixed(places)) || 0;   // and never "-0"
  const controls = $('controls'), note = $('goalStatus');

  // low and high: what may be typed. X, Y and Z get theirs from the robot's allowed area. near: too small a gap to move for.
  const FIELDS = [
    {name: 'x', label: 'X forward', unit: 'cm', step: 1, places: 1, near: .5},
    {name: 'y', label: 'Y left', unit: 'cm', step: 1, places: 1, near: .5},
    {name: 'z', label: 'Z up', unit: 'cm', step: 1, places: 1, near: .5},
    {name: 'tilt', label: 'Tilt', unit: '°', step: 5, places: 0, near: 2, low: -90, high: 90, help: '0 level, 90 up, -90 down'},
    {name: 'turn', label: 'Turn', unit: '°', step: 5, places: 0, near: 2, low: -180, high: 180, help: '0 forward, 90 left, -90 right'},
    {name: 'twist', label: 'Twist', unit: '°', step: 5, places: 0, near: 2, low: -180, high: 180, help: 'Seen from behind, 90 is clockwise'},
    {name: 'grip', label: 'Gripper', unit: '%', step: 5, places: 0, near: 3, low: 0, high: 100, help: '0 closed, 100 open'},
  ];
  const WORDS = {cm: 'cm', '°': 'degrees', '%': 'percent'};
  const make = (tag, set = {}, ...inside) => { const e = Object.assign(document.createElement(tag), set); e.append(...inside); return e; };

  // Each arm: its fields, live (its latest {robot, values}), aim (its last goal's turn, so straight up or
  // down reads back as it was typed), and changed (numbers typed that it has not been sent to yet).
  const ARMS = ['left', 'right'].map(name => ({name, title: name === 'left' ? 'Left arm' : 'Right arm', live: null, aim: null, changed: false, fields: []}));
  const armOf = name => ARMS.find(a => a.name === name), other = arm => ARMS.find(a => a !== arm);

  const head = make('div', {className: 'field armHeads'}, make('span'));
  for (const arm of ARMS) {
    const down = make('button', {className: 'button', type: 'button', textContent: 'Point down', onclick: () => pointDown(arm)});
    const home = make('button', {className: 'button', type: 'button', textContent: 'Start pose', onclick: () => start([{arm, goal: {home: true}, turn: null}])});
    down.setAttribute('aria-label', `${arm.title}: point down`); home.setAttribute('aria-label', `${arm.title}: back to the start pose`);
    head.append(make('div', {}, make('h2', {textContent: arm.title}), make('div', {className: 'armButtons'}, down, home)));
  }
  $('fields').append(head);
  for (const kind of FIELDS) {
    const help = make('small', {id: `goal-${kind.name}-help`, textContent: kind.help || ''});
    const row = make('div', {className: 'field'}, make('div', {className: 'fieldName'}, make('span', {textContent: `${kind.label} (${kind.unit})`}), help));
    for (const arm of ARMS) {
      const f = {...kind, arm}, id = `goal-${arm.name}-${f.name}`;
      const nudger = (sign, text) => {
        const b = make('button', {type: 'button', textContent: text, tabIndex: -1, onclick: () => nudge(f, sign)});   // arrow keys do the same
        b.setAttribute('aria-label', `${arm.title}: ${sign < 0 ? 'lower' : 'raise'} ${f.label} by ${f.step} ${WORDS[f.unit]}`);
        return b;
      };
      // A phone's number pad has no minus sign, so only fields that never need one ask for it.
      f.input = make('input', {id, type: 'text', inputMode: ['x', 'grip'].includes(f.name) ? 'decimal' : 'text', autocomplete: 'off', spellcheck: false, maxLength: 12});
      f.input.setAttribute('aria-label', `${arm.title}, ${f.label}, ${WORDS[f.unit]}`);
      f.input.setAttribute('aria-describedby', `${id}-error ${id}-now ${id}-range ${help.id}`);
      f.now = make('small', {id: id + '-now', className: 'now'});
      f.range = make('small', {id: id + '-range'});
      f.error = make('p', {id: id + '-error', className: 'fieldError'});
      f.cell = make('div', {className: 'cell'}, make('div', {className: 'stepper'}, nudger(-1, '−'), f.input, nudger(1, '+')), f.now, f.range, f.error);
      f.input.addEventListener('input', () => { touch(f); complain(f, ''); });
      f.input.addEventListener('keydown', event => {
        const sign = {ArrowUp: 1, ArrowDown: -1}[event.key];
        if (sign && !event.altKey && !event.ctrlKey && !event.metaKey) { event.preventDefault(); nudge(f, sign); }
      });
      arm.fields.push(f); row.append(f.cell);
    }
    $('fields').append(row);
  }

  let ready = false;     // both arms have been read, and the fields filled
  let wanted = null;     // {arm, goal, sent}: the place being gone to
  let queue = [];        // where to go after that

  function say(text, alert = false) {
    if (note.textContent !== text) note.textContent = text;
    note.classList.toggle('alert', alert);
  }
  function complain(f, text) {
    f.error.textContent = text; f.cell.classList.toggle('wrong', Boolean(text));
    text ? f.input.setAttribute('aria-invalid', 'true') : f.input.removeAttribute('aria-invalid');
  }
  const touch = f => { f.arm.changed = true; };
  const show = (f, value) => value.toFixed(f.places).replace(/^-(0(\.0+)?)$/, '$1');
  function put(f, value) {
    // Rounding must not push a gripper at the very edge out of the allowed area.
    const edge = value < f.low ? f.low : value > f.high ? f.high : value;
    if (Math.abs(edge - value) <= 10 ** -f.places) value = edge;
    f.input.value = String(value); complain(f, '');
  }
  function read(f) {
    const text = f.input.value.trim().replace(/[−–]/g, '-').replace(',', '.');
    if (!text) return {error: 'Enter a number.'};
    if (!/^[+-]?(\d+\.?\d*|\.\d+)$/.test(text)) return {error: 'Use only a number, like 12.5.'};
    const value = Number(text);
    return value < f.low || value > f.high ? {error: `Enter a number from ${f.low} to ${f.high}.`, value} : {value};
  }
  function nudge(f, sign) {
    const typed = read(f).value, from = typed === undefined ? f.arm.live?.values[f.name] : typed;
    if (from === undefined) return;
    const value = from + sign * f.step;
    put(f, round(['turn', 'twist'].includes(f.name) ? half(value) : Math.min(Math.max(value, f.low), f.high), 2));
    touch(f);
  }
  function fill(arm) {
    for (const f of arm.fields) put(f, round(arm.live.values[f.name], f.places));
    arm.changed = false;
  }
  function pointDown(arm) {
    const f = arm.fields.find(f => f.name === 'tilt'); put(f, -90); touch(f);
    if (!wanted) say(`${arm.title}: tilt is set to straight down. Press Go to move.`);
  }

  const half180 = (f, value) => f.unit === '°' ? half(round(value, f.places)) : value;   // -179.8 reads 180, like 179.8
  function look(arm, robot) {
    const {tilt, turn, twist} = fromFacing(robot.facing, arm.aim ?? arm.live?.values.turn);
    const [x, y, z] = robot.tip_m.map(v => v * 100);
    arm.live = {robot, values: {x, y, z, tilt, turn, twist, grip: (robot.gripper ?? 0) * 100}};
    robot.box_m?.forEach(([low, high], i) => {
      const f = arm.fields[i];
      f.low = Math.ceil(low * 1000 - 1e-6) / 10; f.high = Math.floor(high * 1000 + 1e-6) / 10;
      const text = `${f.low} to ${f.high}`;
      if (f.range.textContent !== text) f.range.textContent = text;
    });
    for (const f of arm.fields) {
      const text = `Now ${show(f, half180(f, arm.live.values[f.name]))}`;
      if (f.now.textContent !== text) f.now.textContent = text;
    }
  }
  function forget() {   // a new turn starts over from where the grippers are
    ready = false; queue = [];
    for (const arm of ARMS) { arm.live = arm.aim = null; arm.changed = false; for (const f of arm.fields) f.now.textContent = ''; }
  }

  function next() {
    const {arm, goal, turn} = queue.shift();
    drive.setArm(arm.name);             // this drops whatever was wanted, so it comes first
    wanted = {arm, goal, sent: false}; arm.aim = turn;
    say(`Moving the ${arm.name} arm…`); drive.sendNow();
  }
  function start(list) {
    keepRest();
    for (const {arm} of list) arm.changed = false;
    queue = list; next();
  }
  /** Arms that did not get where they were sent keep counting as changed, so Go carries on with them. */
  function keepRest() {
    for (const {arm, goal} of wanted ? [wanted, ...queue] : queue) if (!goal.home) arm.changed = true;
    wanted = null; queue = [];
  }

  function farOff() {
    const {goal, arm} = wanted, {robot} = arm.live, name = `${arm.title}: this is as close as it can get`;
    if (goal.home) return `${name} to the start pose.`;
    const cm = Math.hypot(...goal.position.map((v, i) => v - robot.tip_m[i])) * 100, degrees = apart(goal.facing, robot.facing);
    const parts = [];
    if (cm >= .1) parts.push(`${cm.toFixed(1)} cm`);
    if (degrees >= 1) parts.push(`${Math.round(degrees)}°`);
    let text = name + (parts.length ? `, ${parts.join(' and ')} away.` : '.');
    const open = Math.round(robot.gripper * 100), asked = Math.round(goal.gripper * 100);
    if (Math.abs(open - asked) > 1) text += ` The gripper is ${open}% open, not ${asked}%.`;
    return text;
  }
  function settle(going) {
    const {arm, goal} = wanted;
    if (going === 'stuck') {
      let text = farOff() + (arm.live.robot.blocked ? ` Reason: ${arm.live.robot.blocked}.` : '');
      wanted = null;
      if (queue.length) text += ` The ${queue[0].arm.name} arm has not moved. Press Go to move it.`;
      keepRest(); say(text, true);
    } else {
      wanted = null;
      if (goal.home) fill(arm);
      if (queue.length) return next();
      say(goal.home ? `The ${arm.name} arm is back at its start pose.` : 'Arrived.');
    }
    drive.sendNow();
  }

  function onState(state) {
    const driving = drive.driving(), {robot} = state, arm = armOf(drive.arm);
    if (!driving) { if (ready || ARMS.some(a => a.live)) forget(); }
    else if (robot.arm === arm.name && robot.tip_m && robot.facing) {
      look(arm, robot);
      if (!ready) {
        // The robot describes one arm at a time, so look at each once. Nothing moves.
        if (!other(arm).live) { say('Reading where the arms are…'); drive.setArm(other(arm).name); return; }
        ready = true; ARMS.forEach(fill); say('Change the numbers, then press Go.');
      }
      if (wanted?.sent && ['arrived', 'stuck'].includes(robot.going)) settle(robot.going);
    }
    controls.disabled = !(driving && ready);
    if (!driving) say(state.mine ? 'You can type when the arms are ready.' : 'Press Start driving to fill in the numbers.');
  }

  /** The robot must first report that it wants nothing, so an answer about the last goal is never taken for this one. */
  function wish() {
    if (!wanted || wanted.arm.name !== drive.arm) return {};
    const {robot} = drive.state;
    if (!wanted.sent && robot.arm === drive.arm && robot.tip_m && robot.going == null && robot.released !== false) wanted.sent = true;
    return wanted.sent ? {goal: wanted.goal} : {};
  }
  function onHold() {
    if (!wanted) return;
    keepRest(); say('Stopped before it arrived. Press Go to carry on.', true);
  }

  $('goal').addEventListener('submit', event => {
    event.preventDefault();
    if (!ready) return;
    const values = new Map(); let first = null;
    for (const arm of ARMS) {
      const v = {}; values.set(arm, v);
      for (const f of arm.fields) {
        const {value, error = ''} = read(f);
        v[f.name] = value; complain(f, error);
        if (error) first ||= f;
      }
    }
    if (first) { keepRest(); say('Not sent. Check the marked numbers.', true); drive.sendNow(); first.input.focus(); return; }
    keepRest();
    const away = arm => arm.fields.some(f => Math.abs(f.unit === '°' ? half(values.get(arm)[f.name] - arm.live.values[f.name]) : values.get(arm)[f.name] - arm.live.values[f.name]) > f.near);
    const changed = ARMS.filter(a => a.changed), going = changed.length ? changed : ARMS.filter(away);
    if (!going.length) { say('Both arms are already there. Change a number first.'); return; }
    start(going.map(arm => {
      const v = values.get(arm);
      return {arm, goal: {position: [v.x / 100, v.y / 100, v.z / 100], facing: toFacing(v), gripper: v.grip / 100}, turn: v.turn};
    }));
  });
  const stop = () => { if (wanted) { keepRest(); say('Stopped. Press Go to carry on.'); drive.sendNow(); } };
  $('stopGoal').onclick = stop;
  addEventListener('keydown', event => { if (event.key === 'Escape') stop(); });
  $('useCurrent').onclick = () => { ARMS.forEach(fill); if (!wanted) say('These are the current numbers. Change them, then press Go.'); };

  Teleop.cameras($('cameras'));
  const drive = Teleop.connect({bar: $('bar'), wish, onHold, onState, bothArms: true});
  say('Press Start driving to fill in the numbers.');
})();
