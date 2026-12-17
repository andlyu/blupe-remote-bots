// The Numbers site: type where the gripper should be, press Go. See docs/teleop-sites.md.
(() => {
  'use strict';
  const {toFacing, fromFacing, apart, half} = TeleopAngles, $ = id => document.getElementById(id);
  const round = (value, places) => Number(value.toFixed(places)) || 0;   // and never "-0"
  const controls = $('controls'), note = $('goalStatus');

  // low and high: what may be typed. X, Y and Z get theirs from the robot's allowed area.
  const FIELDS = [
    {name: 'x', label: 'X forward', unit: 'cm', step: 1, places: 1},
    {name: 'y', label: 'Y left', unit: 'cm', step: 1, places: 1},
    {name: 'z', label: 'Z up', unit: 'cm', step: 1, places: 1},
    {name: 'tilt', label: 'Tilt', unit: '°', step: 5, places: 0, low: -90, high: 90, help: '0\u00a0level, 90\u00a0up, -90\u00a0down'},
    {name: 'turn', label: 'Turn', unit: '°', step: 5, places: 0, low: -180, high: 180, help: '0\u00a0forward, 90\u00a0left, -90\u00a0right'},
    {name: 'twist', label: 'Twist', unit: '°', step: 5, places: 0, low: -180, high: 180, help: 'Seen from behind, 90\u00a0is clockwise'},
    {name: 'grip', label: 'Gripper', unit: '%', step: 5, places: 0, low: 0, high: 100, help: '0\u00a0closed, 100\u00a0open'},
  ];
  const make = (tag, set = {}, ...inside) => { const e = Object.assign(document.createElement(tag), set); e.append(...inside); return e; };
  for (const f of FIELDS) {
    const id = 'goal-' + f.name, by = `${f.step} ${{cm: 'cm', '°': 'degrees', '%': 'percent'}[f.unit]}`;
    const nudger = (sign, text) => {
      const b = make('button', {type: 'button', textContent: text, tabIndex: -1, onclick: () => nudge(f, sign)});   // arrow keys do the same
      b.setAttribute('aria-label', `${sign < 0 ? 'Lower' : 'Raise'} ${f.label} by ${by}`);
      return b;
    };
    // A phone's number pad has no minus sign, so only fields that never need one ask for it.
    f.input = make('input', {id, type: 'text', inputMode: ['x', 'grip'].includes(f.name) ? 'decimal' : 'text', autocomplete: 'off', spellcheck: false, maxLength: 12});
    f.input.setAttribute('aria-describedby', `${id}-error ${id}-now ${id}-help`);
    f.now = make('small', {id: id + '-now', className: 'now'});
    f.help = make('small', {id: id + '-help', textContent: f.help || ''});
    f.error = make('p', {id: id + '-error', className: 'fieldError'});
    f.row = make('div', {className: 'field'}, make('div', {}, make('label', {htmlFor: id, textContent: f.label}), f.now, f.help),
      make('div', {className: 'stepper'}, nudger(-1, '−'), f.input, make('span', {textContent: f.unit}), nudger(1, '+')), f.error);
    f.input.addEventListener('input', () => { f.typed = true; complain(f, ''); });
    f.input.addEventListener('keydown', event => {
      const sign = {ArrowUp: 1, ArrowDown: -1}[event.key];
      if (sign && !event.altKey && !event.ctrlKey && !event.metaKey) { event.preventDefault(); nudge(f, sign); }
    });
    $('fields').append(f.row);
  }
  const field = name => FIELDS.find(f => f.name === name);

  let live = null;       // this arm's latest {robot, values}, in the units of the fields
  let filled = false;    // the fields have had this arm's values
  let wanted = null;     // {goal, sent}: the place being gone to
  let aim = null;        // the last goal's turn, so straight up or down reads back as it was typed

  function say(text, alert = false) {
    if (note.textContent !== text) note.textContent = text;
    note.classList.toggle('alert', alert);
  }
  function complain(f, text) {
    f.error.textContent = text; f.row.classList.toggle('wrong', Boolean(text));
    text ? f.input.setAttribute('aria-invalid', 'true') : f.input.removeAttribute('aria-invalid');
  }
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
    const typed = read(f).value, from = typed === undefined ? live?.values[f.name] : typed;
    if (from === undefined) return;
    const value = from + sign * f.step;
    put(f, round(['turn', 'twist'].includes(f.name) ? half(value) : Math.min(Math.max(value, f.low), f.high), 2));
    f.typed = true;
  }
  function fill(all) {
    for (const f of FIELDS) if (all || !f.typed) { put(f, round(live.values[f.name], f.places)); f.typed = false; }
  }

  function look(robot) {
    const {tilt, turn, twist} = fromFacing(robot.facing, aim ?? live?.values.turn);
    const [x, y, z] = robot.tip_m.map(v => v * 100);
    live = {robot, values: {x, y, z, tilt, turn, twist, grip: (robot.gripper ?? 0) * 100}};
    robot.box_m?.forEach(([low, high], i) => {
      const f = FIELDS[i];
      f.low = Math.ceil(low * 1000 - 1e-6) / 10; f.high = Math.floor(high * 1000 + 1e-6) / 10;
      const text = `Allowed ${f.low} to ${f.high}`;
      if (f.help.textContent !== text) f.help.textContent = text;
    });
    for (const f of FIELDS) {
      const text = `Now ${show(f, half180(f, live.values[f.name]))}${f.unit === 'cm' ? ' cm' : f.unit}`;
      if (f.now.textContent !== text) f.now.textContent = text;
    }
  }
  const half180 = (f, value) => f.unit === '°' ? half(round(value, f.places)) : value;   // -179.8 reads 180, like 179.8

  function forget() {   // another arm, or a new turn: start over from where that gripper is
    live = aim = null; filled = false;
    for (const f of FIELDS) { f.typed = false; f.now.textContent = ''; }
  }

  function go(goal, turn) { wanted = {goal, sent: false}; aim = turn; say('Moving…'); drive.sendNow(); }
  function drop(text, alert) { wanted = null; say(text, alert); drive.sendNow(); }

  function farOff() {
    const {goal} = wanted, {robot} = live;
    if (goal.home) return 'This is as close as it can get to the start pose.';
    const cm = Math.hypot(...goal.position.map((v, i) => v - robot.tip_m[i])) * 100, degrees = apart(goal.facing, robot.facing);
    const parts = [];
    if (cm >= .1) parts.push(`${cm.toFixed(1)} cm`);
    if (degrees >= 1) parts.push(`${Math.round(degrees)}°`);
    let text = parts.length ? `This is as close as it can get: ${parts.join(' and ')} away.` : 'This is as close as it can get.';
    const open = Math.round(robot.gripper * 100), asked = Math.round(goal.gripper * 100);
    if (Math.abs(open - asked) > 1) text += ` The gripper is ${open}% open, not ${asked}%.`;
    return text;
  }

  function onState(state) {
    const driving = drive.driving(), {robot} = state;
    if (!driving) { if (live) forget(); }
    else if (robot.arm !== drive.arm) { if (live?.robot.arm !== drive.arm) forget(); }
    else if (robot.tip_m && robot.facing) {
      look(robot);
      if (!filled) { filled = true; fill(false); if (!wanted) say('Change the numbers, then press Go.'); }
      if (wanted?.sent && robot.going === 'arrived') drop(wanted.goal.home ? 'Arrived at the start pose.' : 'Arrived.');
      else if (wanted?.sent && robot.going === 'stuck') drop(farOff() + (robot.blocked ? ` Reason: ${robot.blocked}.` : ''), true);
    }
    controls.disabled = !(driving && live);
    if (!driving) say(state.mine ? 'You can type when the arms are ready.' : 'Press Start driving to fill in the numbers.');
  }

  /** The robot must first report that it wants nothing, so an answer about the last goal is never taken for this one. */
  function wish() {
    if (!wanted) return {};
    const {robot} = drive.state;
    if (!wanted.sent && robot.arm === drive.arm && robot.going == null && robot.released !== false) wanted.sent = true;
    return wanted.sent ? {goal: wanted.goal} : {};
  }
  function onHold() {
    if (wanted) say('Stopped before it arrived. Press Go to carry on.', true);
    wanted = null;
  }

  $('goal').addEventListener('submit', event => {
    event.preventDefault();
    const v = {}; let first = null;
    for (const f of FIELDS) {
      const {value, error = ''} = read(f);
      v[f.name] = value; complain(f, error);
      if (error) first ||= f;
    }
    if (first) { drop('Not sent. Check the marked numbers.', true); first.input.focus(); return; }
    go({position: [v.x / 100, v.y / 100, v.z / 100], facing: toFacing(v), gripper: v.grip / 100}, v.turn);
  });
  const stop = () => { if (wanted) drop('Stopped. Press Go to carry on.'); };
  $('stopGoal').onclick = stop;
  addEventListener('keydown', event => { if (event.key === 'Escape') stop(); });
  $('goHome').onclick = () => go({home: true}, null);
  $('useCurrent').onclick = () => { fill(true); if (!wanted) say('These are the current numbers. Change them, then press Go.'); };
  $('pointDown').onclick = () => { const f = field('tilt'); put(f, -90); f.typed = true; if (!wanted) say('Tilt is set to straight down. Press Go to move.'); };

  Teleop.cameras($('cameras'));
  const drive = Teleop.connect({bar: $('bar'), wish, onHold, onState});
  say('Press Start driving to fill in the numbers.');
})();
