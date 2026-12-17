// What the Keyboard, Drag and Numbers sites share: cameras, taking a turn, and sending what is wanted.
// See docs/teleop-sites.md. A page says what it wants right now; the robot holds still when that stops.
(() => {
  'use strict';
  const API = '/teleop/api/', BEAT_MS = 33, SLOW_MS = 700, NOTHING = {move: [0, 0, 0], turn: [0, 0, 0], grip: null, goal: null};
  // Where each camera sits in the two streams: the Room stream everyone sees, and the quick one sent while someone drives.
  const PARTS = {observer: 'Room', left: 'Left', top: 'Top', right: 'Right'};
  const ROOM = {path: 'whep', w: 2560, h: 1080, observer: [0, 0, 1920, 1080], left: [1920, 0, 640, 360], top: [1920, 360, 640, 360], right: [1920, 720, 640, 360]};
  const QUICK = {path: 'quick/whep', w: 1440, h: 810, observer: [0, 0, 960, 540], left: [0, 540, 480, 270], top: [480, 540, 480, 270], right: [960, 540, 480, 270]};
  const make = (tag, name, text) => { const e = document.createElement(tag); if (name) e.className = name; if (text) e.textContent = text; return e; };
  const button = (name, text) => { const e = make('button', name, text); e.type = 'button'; return e; };

  /** One stream into a hidden video element; onPicture after each new picture. */
  function watch(layout, onPicture) {
    const video = document.createElement('video');
    video.muted = video.playsInline = video.autoplay = true;
    const feed = {video, layout, last: 0, close() { feed.closed = true; reader.close(); video.srcObject = null; }};
    const next = () => video.requestVideoFrameCallback ? video.requestVideoFrameCallback(shown) : setTimeout(() => video.readyState > 1 ? shown() : next(), 33);
    const shown = () => { if (feed.closed) return; feed.last = performance.now(); onPicture(feed); next(); };
    const reader = new MediaMTXWebRTCReader({url: new URL('/teleop/video/' + layout.path, location.href).href, onError: () => {},   // it retries by itself
      onTrack: event => {
        // Show each picture as it arrives instead of saving some up for smoothness.
        try { event.receiver.playoutDelayHint = 0; event.receiver.jitterBufferTarget = 0; } catch { /* older browser */ }
        if (video.srcObject !== event.streams[0]) video.srcObject = event.streams[0];
        video.play().catch(() => {});
      }});
    next();
    return feed;
  }
  let quicken = () => {};                                   // connect() says when this page is driving

  function cameras(box, names = Object.keys(PARTS)) {
    const note = make('p', 'videoNote', 'Connecting to the cameras…'), views = make('div', 'views');
    const screens = names.map(name => {
      const label = PARTS[name], figure = make('figure'), canvas = make('canvas');
      canvas.width = name === 'observer' ? 1280 : 640; canvas.height = canvas.width * 9 / 16;
      canvas.setAttribute('role', 'img'); canvas.setAttribute('aria-label', label + ' camera, live');
      figure.append(canvas, make('figcaption', '', label)); views.append(figure);
      return {name, pen: canvas.getContext('2d'), canvas};
    });
    box.append(views, note);
    let room = null, quick = null, last = 0;
    const fresh = feed => Boolean(feed && performance.now() - feed.last < 1000);
    const paint = feed => {
      if (feed === room && fresh(quick)) return;
      last = performance.now(); note.textContent = '';
      const across = feed.video.videoWidth / feed.layout.w, down = feed.video.videoHeight / feed.layout.h;
      for (const {name, pen, canvas} of screens) { const [x, y, w, h] = feed.layout[name]; pen.drawImage(feed.video, x * across, y * down, w * across, h * down, 0, 0, canvas.width, canvas.height); }
    };
    if (window.MediaMTXWebRTCReader && window.RTCPeerConnection) {
      room = watch(ROOM, paint);
      quicken = on => { if (on && !quick) quick = watch(QUICK, paint); else if (!on && quick) { quick.close(); quick = null; } };
    } else note.textContent = 'This browser cannot show the live cameras.';
    const started = performance.now();
    setInterval(() => { if (!document.hidden && room && performance.now() - Math.max(last, started) > 4000) note.textContent = last ? 'The cameras stopped. Reconnecting…' : 'The cameras are not answering yet.'; }, 1000);
    addEventListener('pagehide', () => { room?.close(); quick?.close(); });

    // The quick stream says when each picture was taken, in blocks beside the Room picture.
    const strip = make('canvas'); strip.width = 384; strip.height = 96;
    const reading = strip.getContext('2d', {willReadFrequently: true});
    function delays() {
      if (!fresh(quick)) return null;
      reading.drawImage(quick.video, 960, 0, 384, 96, 0, 0, 384, 96);
      const {data} = reading.getImageData(0, 0, 384, 96), now = Date.now(), result = {};
      ['observer', 'left', 'top', 'right'].forEach((name, i) => {
        const bytes = new Uint8Array(8);
        for (let bit = 0; bit < 64; bit++) if (data[4 * (((i * 2 + (bit >> 5)) * 12 + 6) * 384 + (bit & 31) * 12 + 6)] > 127) bytes[bit >> 3] |= 128 >> (bit & 7);
        let crc = 0;
        for (const byte of bytes.subarray(0, 7)) { crc ^= byte; for (let k = 0; k < 8; k++) crc = crc & 128 ? (crc << 1 ^ 7) & 255 : crc << 1; }
        if (bytes[0] === 0xd5 && crc === bytes[7]) result[name] = now - bytes.subarray(1, 7).reduce((sum, byte) => sum * 256 + byte, 0);
      });
      return result;
    }
    return {live: () => performance.now() - last < 1500, quick: () => fresh(quick), delays};
  }

  /** bar: element for the Start/Stop row. wish(): what the page wants right now, or {} for nothing.
   *  onHold(why): drop whatever is wanted; it counts again only once wish() has been empty.
   *  onState(state): after every answer. */
  function connect({bar, wish, onHold = () => {}, onState = () => {}}) {
    let id = null, seq = 0, arm = 'left', busy = '', problem = '', paused = '', wanting = 0, newest = 0;
    let state = {phase: 'connecting', mine: false, robot: {}};
    const waiting = new Map();
    try { id = sessionStorage.getItem('teleopTurn'); arm = sessionStorage.getItem('teleopArm') || 'left'; } catch { /* private window */ }
    const keep = (name, value) => { try { value ? sessionStorage.setItem(name, value) : sessionStorage.removeItem(name); } catch { /* private window */ } };

    const start = button('button primary', 'Start driving'), stop = button('button', 'Stop and park');
    const status = make('p'); status.setAttribute('role', 'status');
    const arms = make('div', 'armSwitch'); arms.setAttribute('role', 'group'); arms.setAttribute('aria-label', 'Arm');
    const choices = ['left', 'right'].map(name => { const b = button('', name === 'left' ? 'Left arm' : 'Right arm'); b.onclick = () => setArm(name); arms.append(b); return [name, b]; });
    bar.classList.add('driveBar'); bar.append(start, stop, arms, status);

    const driving = () => state.mine && state.phase === 'driving';
    const empty = want => !want.goal && !want.grip && ![...(want.move || []), ...(want.turn || [])].some(Boolean);
    function setArm(name) { if (name === arm) return; hold(''); arm = name; keep('teleopArm', arm); draw(); onState(state); }
    function hold(why) { paused = why; wanting = 0; onHold(why); draw(); }

    function draw() {
      const mine = state.mine, {phase, robot = {}} = state;
      start.hidden = mine; start.disabled = Boolean(busy) || phase !== 'free';
      stop.hidden = !mine || phase === 'parking'; stop.disabled = busy === 'end';
      arms.hidden = !driving() && phase !== 'free'; for (const [name, b] of choices) b.setAttribute('aria-pressed', String(name === arm));
      const left = state.seconds_left, clock = left == null ? '' : `${Math.floor(left / 60)}:${String(Math.floor(left % 60)).padStart(2, '0')} left`;
      let text = problem, alert = Boolean(problem);
      if (!text && busy === 'start') text = 'Asking for the arms…';
      if (!text && mine) {
        if (phase === 'raising') text = 'The arms are powering up and rising. This takes about 20 seconds.';
        else if (phase === 'parking') text = 'Parking the arms…';
        else if (driving()) { text = paused || (robot.blocked ? `Stopped: ${robot.blocked}` : 'You are driving'); alert = Boolean(paused || robot.blocked); if (clock) text += ` · ${clock}`; }
        else { text = state.message || 'Driving stopped.'; alert = true; }
      }
      if (!text) text = {free: 'The arms are free.', connecting: 'Checking on the arms…'}[phase] || state.message || 'The arms are not available right now.';
      if (status.textContent !== text) status.textContent = text;
      status.classList.toggle('alert', alert);
    }

    async function ask(name, body, keepalive = false) {
      const response = await fetch(API + name, {method: body ? 'POST' : 'GET', cache: 'no-store', keepalive,
        ...(body && {headers: {'content-type': 'application/json'}, body: JSON.stringify(body)})});
      const answer = await response.json().catch(() => ({}));
      if (!response.ok) throw Object.assign(new Error(answer.error || 'BluPe did not answer. Check your connection.'), {code: response.status});
      return answer;
    }
    function take(answer) {
      const was = driving();
      state = {...answer, robot: answer.robot || {}};
      if (id && !state.mine) { id = null; keep('teleopTurn'); }
      if (was !== driving()) { waiting.clear(); hold(''); }
      quicken(state.mine && state.phase !== 'parking');
      draw(); onState(state);
    }
    start.onclick = async () => {
      busy = 'start'; problem = ''; draw();
      try { const answer = await ask('start', {arm}); id = answer.id; keep('teleopTurn', id); seq = newest = 0; busy = ''; take(answer); }
      catch (error) { problem = error.message; setTimeout(() => { problem = ''; draw(); }, 6000); }
      busy = ''; draw();
    };
    stop.onclick = async () => {
      busy = 'end'; hold('');
      try { take(await ask('end', {id})); } catch (error) { problem = error.message; setTimeout(() => { problem = ''; draw(); }, 6000); }
      busy = ''; draw();
    };

    // While driving: one message per beat, repeating what is wanted.
    async function send() {
      if (!driving() || busy === 'end') return;
      const now = performance.now(), oldest = Math.min(...waiting.values());
      let want = {...NOTHING, ...wish()};
      if (now - oldest > SLOW_MS && !empty(want)) { hold('The connection is slow, so the arm is holding. Try again.'); want = NOTHING; }
      if (paused && !empty(want)) paused = '';
      wanting = empty(want) ? 0 : wanting || now;
      if (waiting.size > 40) return;
      const number = ++seq; waiting.set(number, now);
      try {
        const answer = await ask('send', {id, seq: number, arm, ...want});
        if (number < newest) return;
        newest = number;
        // Wanted for a while, yet the robot is holding: it missed us for a moment and needs a fresh start.
        if (wanting && performance.now() - wanting > 600 && answer.robot?.released === false && answer.mine && answer.phase === 'driving') hold('The connection dropped for a moment, so the arm is holding. Try again.');
        take(answer);
      } catch (error) {
        if (error.code && error.code < 500) look();
        else if (wanting) hold('The connection dropped, so the arm is holding. Try again.');
      } finally { waiting.delete(number); }
    }
    let looking = false;
    async function look() {
      if (looking) return;
      looking = true;
      try { take(await ask('status' + (id ? '?id=' + encodeURIComponent(id) : ''))); }
      catch { if (!state.mine) { state = {phase: 'connecting', mine: false, robot: state.robot}; draw(); } }
      looking = false;
    }
    setInterval(send, BEAT_MS);
    setInterval(() => { if (!driving() && !document.hidden) look(); }, 1000);
    addEventListener('visibilitychange', () => { if (document.hidden) hold(driving() ? 'Holding while this tab is hidden' : ''); else look(); });
    addEventListener('blur', () => { if (driving()) hold('Holding. Click this page to go on.'); });
    addEventListener('focus', () => { paused = ''; draw(); });
    draw(); look();
    return {get arm() { return arm; }, setArm, driving, get state() { return state; }, hold, sendNow: send};
  }
  window.Teleop = {cameras, connect};
})();
