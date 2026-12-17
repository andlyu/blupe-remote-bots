// What the Keyboard, Drag and Numbers sites share: cameras, who is driving, taking a turn, and sending what is wanted.
// See docs/teleop-sites.md. A page says what it wants right now; the robot holds still when that stops.
(() => {
  'use strict';
  const API = '/teleop/api/', BEAT_MS = 33, SLOW_MS = 700, NOTHING = {move: [0, 0, 0], turn: [0, 0, 0], grip: null, goal: null};
  // Where each camera sits in the Room stream, which everyone sees. The driver also gets each camera by itself, with far less delay.
  const PARTS = {observer: ['Room', 0, 0, 1920, 1080], left: ['Left', 1920, 0, 640, 360], top: ['Top', 1920, 360, 640, 360], right: ['Right', 1920, 720, 640, 360]};
  const QUICK = ['observer', 'left', 'top', 'right'], HEAD = 18;
  const make = (tag, name, text) => { const e = document.createElement(tag); if (name) e.className = name; if (text) e.textContent = text; return e; };
  const button = (name, text) => { const e = make('button', name, text); e.type = 'button'; return e; };

  /** The driver's own cameras. show(name, picture, taken) for each new picture, as soon as it arrives. */
  function quickVideo(id, show) {
    let closed = false, abort = null;
    const decoders = QUICK.map(name => {
      const taken = new Map(); let decoder = null, whole = false;
      return {
        reset() { if (decoder && decoder.state !== 'closed') decoder.close(); decoder = null; whole = false; taken.clear(); },
        feed(key, number, at, data) {
          if (!decoder || decoder.state === 'closed') {
            whole = false;
            decoder = new VideoDecoder({error: () => abort?.abort(), output: picture => { show(name, picture, taken.get(picture.timestamp)); taken.delete(picture.timestamp); picture.close(); }});
            decoder.configure({codec: 'avc1.42E01F', optimizeForLatency: true});
          }
          if (!key && !whole) return;
          whole = true; taken.set(number, at); if (taken.size > 60) taken.delete(taken.keys().next().value);
          decoder.decode(new EncodedVideoChunk({type: key ? 'key' : 'delta', timestamp: number, data}));
        }};
    });
    async function play() {
      abort = new AbortController();
      const response = await fetch(API + 'video?id=' + encodeURIComponent(id), {signal: abort.signal, cache: 'no-store'});
      if (!response.ok) throw new Error('no cameras');
      const reader = response.body.getReader(); let rest = new Uint8Array(0);
      for (;;) {
        const {value, done} = await reader.read(); if (done) return;
        const all = new Uint8Array(rest.length + value.length); all.set(rest); all.set(value, rest.length);
        const view = new DataView(all.buffer); let at = 0;
        while (all.length - at >= HEAD) {
          const size = view.getUint32(at + 14, true); if (all.length - at < HEAD + size) break;
          decoders[view.getUint8(at)]?.feed(view.getUint8(at + 1), view.getUint32(at + 2, true), view.getFloat64(at + 6, true), all.slice(at + HEAD, at + HEAD + size));
          at += HEAD + size;
        }
        rest = all.slice(at);
      }
    }
    (async () => {
      while (!closed) {
        try { await play(); } catch { /* the Room stream shows meanwhile */ }
        decoders.forEach(d => d.reset());
        if (!closed) await new Promise(resolve => setTimeout(resolve, 500));
      }
    })();
    return {close() { closed = true; abort?.abort(); }};
  }
  let quicken = () => {};                                   // connect() passes this page's turn, or null

  function cameras(box, names = ['observer', 'left', 'top', 'right']) {
    const video = document.createElement('video'), note = make('p', 'videoNote', 'Connecting to the cameras…'), views = make('div', 'views');
    video.muted = video.playsInline = video.autoplay = true;
    const screens = names.map(name => {
      const [label, x, y, w, h] = PARTS[name], figure = make('figure'), canvas = make('canvas');
      canvas.width = Math.min(w, 1280); canvas.height = canvas.width * 9 / 16;
      canvas.setAttribute('role', 'img'); canvas.setAttribute('aria-label', label + ' camera, live');
      figure.append(canvas, make('figcaption', '', label)); views.append(figure);
      return {name, pen: canvas.getContext('2d'), canvas, x, y, w, h, quick: -Infinity, delays: []};
    });
    box.append(views, note);
    let last = 0;
    const paint = () => {
      const now = last = performance.now(); note.textContent = '';
      const across = video.videoWidth / 2560, down = video.videoHeight / 1080;
      // A camera that arrives the quick way is never painted over with the older picture.
      for (const s of screens) if (now - s.quick > 1000) s.pen.drawImage(video, s.x * across, s.y * down, s.w * across, s.h * down, 0, 0, s.canvas.width, s.canvas.height);
      next();
    };
    const next = () => video.requestVideoFrameCallback ? video.requestVideoFrameCallback(paint) : setTimeout(() => video.readyState > 1 ? paint() : next(), 60);
    next();
    const show = (name, picture, taken) => {
      const s = screens.find(s => s.name === name); if (!s) return;
      s.pen.drawImage(picture, 0, 0, s.canvas.width, s.canvas.height);
      s.quick = last = performance.now(); note.textContent = '';
      if (taken) { s.delays.push(Date.now() - taken); if (s.delays.length > 3000) s.delays.shift(); }
    };
    let reader = null, quick = null, turn = null;
    const connect = () => {
      reader = new MediaMTXWebRTCReader({url: new URL('/teleop/video/whep', location.href).href, onError: () => {},   // it retries by itself
        onTrack: event => { if (video.srcObject !== event.streams[0]) video.srcObject = event.streams[0]; video.play().catch(() => {}); }});
    };
    const able = window.MediaMTXWebRTCReader && window.RTCPeerConnection;
    if (able) connect();
    else note.textContent = window.RTCPeerConnection ? 'The live cameras did not load. Try reloading the page.' : 'This browser cannot show the live cameras.';
    Teleop.delays = () => Object.fromEntries(screens.map(s => [s.name, s.delays.slice()]));   // ms from camera to drawn, by this computer's clock (the next screen refresh adds up to 17); for measuring
    quicken = id => {
      if (id === turn || !window.VideoDecoder) return;
      quick?.close(); turn = id; quick = id ? quickVideo(id, show) : null;
    };
    // Once every camera here arrives the quick way, stop the Room stream: both at once slow each other down.
    setInterval(() => {
      const now = performance.now(), all = screens.every(s => now - s.quick < 1000), none = screens.some(s => now - s.quick > 2000);
      if (reader && quick && all) { reader.close(); reader = null; video.srcObject = null; }
      else if (!reader && none && able) connect();
    }, 500);
    const started = performance.now();
    setInterval(() => { if (!document.hidden && (reader || quick) && performance.now() - Math.max(last, started) > 4000) note.textContent = last ? 'The cameras stopped. Reconnecting…' : 'The cameras are not answering yet.'; }, 1000);
    addEventListener('pagehide', () => { reader?.close(); quick?.close(); });
    return {live: () => performance.now() - last < 1500};
  }

  /** Asks who is driving and what for, and checks the email with a code once a month. begin(purpose) asks for the arms. */
  function visitorForm(begin) {
    const dialog = make('dialog', 'whoDialog'), head = make('div', 'previewToolbar'), title = make('h2', '', 'Before you drive');
    const close = button('closePreview', '×'); close.setAttribute('aria-label', 'Close'); close.onclick = () => dialog.close();
    title.id = 'whoTitle'; dialog.setAttribute('aria-labelledby', title.id); head.append(title, close);
    const field = (text, tag, settings) => {
      const box = make('div', 'whoField'), label = make('label', '', text), input = Object.assign(make(tag), settings);
      input.id = label.htmlFor = 'who-' + settings.name; input.required = true; box.append(label, input); return {box, input};
    };
    const form = (...parts) => { const f = make('form', 'whoForm'); f.noValidate = true; f.append(...parts); return f; };
    const alert = () => { const p = make('p', 'whoProblem'); p.setAttribute('role', 'alert'); return p; };
    const go = text => { const b = button('button primary', text); b.type = 'submit'; return b; };

    const known = make('p', 'whoKnown'), knownText = make('span'), other = button('linkButton', 'Not you?'); known.append(knownText, ' ', other);
    const name = field('Your name', 'input', {name: 'name', type: 'text', autocomplete: 'name', maxLength: 32});
    const email = field('Your email', 'input', {name: 'email', type: 'email', autocomplete: 'email', maxLength: 254});
    const purpose = field('What are you trying to do?', 'textarea', {name: 'purpose', rows: 2, maxLength: 300});
    const next = go('Email me a code'), problem = alert();
    const about = form(known, name.box, email.box, purpose.box, make('p', 'whoNote', 'We save your answers with your turn. Other visitors can’t see them.'), problem, next);

    const sent = make('p', 'whoNote'), code = field('Six-digit code', 'input', {name: 'code', type: 'text', inputMode: 'numeric', autocomplete: 'one-time-code', maxLength: 6});
    const check = go('Start driving'), back = button('button', 'Change email or resend'), codeProblem = alert(), row = make('div', 'whoRow');
    row.append(check, back); const confirm = form(sent, code.box, codeProblem, row);
    dialog.append(head, about, confirm); document.body.append(dialog);

    let verified = false, ticket = '';
    const ask = async (path, body) => {
      const response = await fetch('/teleop/visitor/' + path, {method: body ? 'POST' : 'GET', cache: 'no-store',
        ...(body && {headers: {'content-type': 'application/json'}, body: JSON.stringify(body)})}).catch(() => null);
      const answer = await response?.json().catch(() => null);
      if (!response?.ok || !answer) throw new Error(answer?.error || 'BluPe did not answer. Check your connection.');
      return answer;
    };
    function show(step, text = '') {
      about.hidden = step !== about; confirm.hidden = step !== confirm;
      known.hidden = !verified; name.box.hidden = email.box.hidden = verified;
      next.textContent = verified ? 'Start driving' : 'Email me a code';
      problem.textContent = step === about ? text : ''; codeProblem.textContent = step === confirm ? text : '';
      const first = step === confirm ? code.input : [name, email, purpose].find(f => !f.box.hidden && !f.input.value) || purpose;
      (first.input || first).focus();
    }
    function learn(me) {
      verified = me.verified;
      if (verified) { knownText.textContent = `Driving as ${me.name} (${me.email}).`; name.input.value = me.name; email.input.value = me.email; purpose.input.value ||= me.purpose; }
    }
    const working = (f, step, work) => async event => {
      event?.preventDefault();
      const buttons = f.querySelectorAll('button'); buttons.forEach(b => { b.disabled = true; });
      let text = null;
      try { await work(); } catch (error) { text = error.message; }
      buttons.forEach(b => { b.disabled = false; });
      if (text !== null && dialog.open) show(step, text);
    };
    const begun = () => { dialog.close(); begin(purpose.input.value.trim()); };
    about.onsubmit = working(about, about, async () => {
      const missing = [[name, 'Enter your name.'], [email, 'Enter your email.'], [purpose, 'Tell us what you are trying to do.']].find(([f]) => !f.box.hidden && !f.input.value.trim());
      if (missing) { missing[0].input.value = ''; throw new Error(missing[1]); }
      if (verified) return begun();
      ticket = (await ask('code', {name: name.input.value, email: email.input.value, purpose: purpose.input.value})).ticket;
      sent.textContent = `We sent a code to ${email.input.value.trim()}. It works for 10 minutes. Check your spam folder if you don’t see it.`;
      code.input.value = ''; show(confirm);
    });
    confirm.onsubmit = working(confirm, confirm, async () => {
      learn(await ask('verify', {ticket, code: code.input.value.trim(), name: name.input.value})); begun();
    });
    back.onclick = () => show(about);
    other.onclick = working(about, about, async () => { await ask('forget', {}); verified = false; name.input.value = email.input.value = purpose.input.value = ''; show(about); });
    return {async open(text = '') {
      let problem = text;
      try { learn(await ask('me')); } catch (error) { problem ||= error.message; }
      if (!dialog.open) dialog.showModal();
      show(about, problem);
    }};
  }

  /** bar: element for the Start/Stop row. wish(): what the page wants right now, or {} for nothing.
   *  onHold(why): drop whatever is wanted; it counts again only once wish() has been empty.
   *  onState(state): after every answer.  bothArms: the page shows both arms and picks one itself. */
  function connect({bar, wish, onHold = () => {}, onState = () => {}, bothArms = false}) {
    let id = null, seq = 0, arm = 'left', busy = '', problem = '', paused = '', wanting = 0, newest = 0;
    let state = {phase: 'connecting', mine: false, robot: {}};
    const waiting = new Map();
    try { id = sessionStorage.getItem('teleopTurn'); arm = sessionStorage.getItem('teleopArm') || 'left'; } catch { /* private window */ }
    const keep = (name, value) => { try { value ? sessionStorage.setItem(name, value) : sessionStorage.removeItem(name); } catch { /* private window */ } };

    const start = button('button primary', 'Start driving'), stop = button('button', 'Stop and park');
    const status = make('p'); status.setAttribute('role', 'status');
    const timer = make('p', 'turnClock');                   // apart from the status, so it is not read out every second
    const arms = make('div', 'armSwitch'); arms.setAttribute('role', 'group'); arms.setAttribute('aria-label', 'Arm');
    const choices = ['left', 'right'].map(name => { const b = button('', name === 'left' ? 'Left arm' : 'Right arm'); b.onclick = () => setArm(name); arms.append(b); return [name, b]; });
    bar.classList.add('driveBar'); bar.append(start, stop, arms, status, timer);

    const driving = () => state.mine && state.phase === 'driving';
    const empty = want => !want.goal && !want.grip && ![...(want.move || []), ...(want.turn || [])].some(Boolean);
    function setArm(name) { if (name === arm) return; hold(''); arm = name; keep('teleopArm', arm); draw(); onState(state); }
    function hold(why) { paused = why; wanting = 0; onHold(why); draw(); }

    function draw() {
      const mine = state.mine, {phase, robot = {}} = state;
      start.hidden = mine; start.disabled = Boolean(busy) || phase !== 'free';
      stop.hidden = !mine || phase === 'parking'; stop.disabled = busy === 'end';
      arms.hidden = bothArms || !driving() && phase !== 'free'; for (const [name, b] of choices) b.setAttribute('aria-pressed', String(name === arm));
      const left = state.seconds_left, clock = left == null ? '' : `${Math.floor(left / 60)}:${String(Math.floor(left % 60)).padStart(2, '0')} left`;
      let text = problem, alert = Boolean(problem);
      if (!text && busy === 'start') text = 'Asking for the arms…';
      if (!text && mine) {
        if (phase === 'raising') text = 'The arms are powering up and rising. This takes about 20 seconds.';
        else if (phase === 'parking') text = 'Parking the arms…';
        else if (driving()) { text = paused || (robot.blocked ? `Stopped: ${robot.blocked}` : 'You are driving'); alert = Boolean(paused || robot.blocked); }
        else { text = state.message || 'Driving stopped.'; alert = true; }
      }
      if (!text) text = {free: 'The arms are free.', connecting: 'Checking on the arms…'}[phase] || state.message || 'The arms are not available right now.';
      if (status.textContent !== text) status.textContent = text;
      const shown = mine && driving() ? clock : ''; if (timer.textContent !== shown) timer.textContent = shown;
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
      quicken(state.mine ? id : null);
      draw(); onState(state);
    }
    const who = visitorForm(begin);
    start.onclick = async () => { busy = 'who'; problem = ''; draw(); await who.open(); busy = ''; draw(); };
    async function begin(purpose) {
      busy = 'start'; problem = ''; draw();
      try { const answer = await ask('start', {arm, purpose}); id = answer.id; keep('teleopTurn', id); seq = newest = 0; busy = ''; take(answer); }
      catch (error) {
        if (error.code === 401) who.open(error.message);
        else { problem = error.message; setTimeout(() => { problem = ''; draw(); }, 6000); }
      }
      busy = ''; draw();
    }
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
    addEventListener('visibilitychange', () => { if (document.hidden) hold(driving() ? 'Holding while this tab is hidden' : ''); else { paused = ''; draw(); look(); } });
    addEventListener('blur', () => { if (driving()) hold('Holding. Click this page to go on.'); });
    addEventListener('focus', () => { paused = ''; draw(); });
    draw(); look();
    return {get arm() { return arm; }, setArm, driving, get state() { return state; }, hold, sendNow: send};
  }
  window.Teleop = {cameras, connect};
})();
