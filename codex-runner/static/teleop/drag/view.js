// The 3D view: both real arms, and a see-through gripper to drag with its height arrow and turning rings.
// Positions and turns go in and out in the robot's own numbers; see arms.js for how the arms are placed.
window.DragView = (() => {
  'use strict';
  const START = {around: -.62, up: .62, far: 1.45, middle: [.27, 0, .08]};       // from the same side as the Room camera
  const RING = .115, COLOURS = {x: 0xfdd663, y: 0x81c995, z: 0xf28b82, up: 0xa8c7fa};
  const limit = (v, low, high) => Math.min(Math.max(v, low), high);

  /** onGrab(): a drag began. onMove(position, quaternion): the target moved. onDrop(): let go. */
  function create(canvas, buffer, {onGrab, onMove, onDrop, onHover}) {
    const renderer = new THREE.WebGLRenderer({canvas, antialias: true, alpha: true});
    const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(38, 1, .02, 20), rayer = new THREE.Raycaster();
    const V = (...n) => new THREE.Vector3(...n), UP = V(0, 0, 1);
    camera.up.copy(UP);
    scene.add(new THREE.HemisphereLight(0xffffff, 0x4a4d51, 1.7));
    for (const [x, y, z, power] of [[1.2, -.8, 2, 2.2], [-1, 1, 1.2, .8]]) { const light = new THREE.DirectionalLight(0xffffff, power); light.position.set(x, y, z); scene.add(light); }

    // The real arms are black with white covers; lighter greys keep them readable on a dark page.
    const skins = {};
    for (const [name, light, dark] of [['on', 0xe8eaed, 0x80868b], ['off', 0x8f9397, 0x55595d]])
      skins[name] = {light: new THREE.MeshStandardMaterial({color: light, roughness: .6}), dark: new THREE.MeshStandardMaterial({color: dark, roughness: .55, metalness: .1})};
    const skin = (part, on) => skins[on ? 'on' : 'off'][/link[23]/.test(part) ? 'light' : 'dark'];
    const arms = YamArms.build(THREE, buffer, part => skin(part, true));
    scene.add(arms.left.frame, arms.right.frame);

    const plain = (color, opacity = 1, extra = {}) => new THREE.MeshBasicMaterial({color, opacity, transparent: opacity < 1, ...extra});
    const table = new THREE.Mesh(new THREE.BoxGeometry(.92, 1.5, .02), new THREE.MeshStandardMaterial({color: 0x4a4d51, roughness: 1}));
    table.position.set(.53, 0, arms.tableZ - .011); scene.add(table);
    const lines = []; for (let x = .1; x < 1; x += .1) lines.push(x, -.75, 0, x, .75, 0); for (let y = -.7; y < .75; y += .1) lines.push(.07, y, 0, .99, y, 0);
    const grid = new THREE.LineSegments(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(lines, 3)), new THREE.LineBasicMaterial({color: 0x5f6368}));
    grid.position.z = arms.tableZ; scene.add(grid);
    const rail = new THREE.Mesh(new THREE.BoxGeometry(.1, 1.5, -arms.tableZ), new THREE.MeshStandardMaterial({color: 0x6b6f73, roughness: .7}));
    rail.position.set(.005, 0, arms.tableZ / 2 - .0005); scene.add(rail);

    // The target. Its parts sit in `frame`, which is moved into the frame of the arm being driven.
    const frame = new THREE.Group(), target = new THREE.Group(), handles = new THREE.Group(), rings = new THREE.Group();
    const glass = new THREE.MeshStandardMaterial({color: 0x8ab4f8, emissive: 0x2b5797, roughness: .5, transparent: true, opacity: .55, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2});
    const ghost = arms.gripper(glass); target.add(ghost.whole);
    const pick = [], fine = [], above = {depthTest: false, transparent: true};
    // `fat` is the easy-to-hit shape. Over the gripper itself only `slim` counts, so that dragging the gripper moves it.
    const handle = (name, parent, shapes, fat, slim, place = () => {}) => {
      const material = plain(COLOURS[name], 1, above), hidden = [fat, slim].map(s => new THREE.Mesh(s, plain(0, 0, {depthWrite: false, side: THREE.DoubleSide})));
      for (const shape of [...shapes.map(s => new THREE.Mesh(s, material)), ...hidden]) { shape.renderOrder = 5; place(shape); parent.add(shape); }
      for (const shape of hidden) shape.userData = {name, material};
      pick.push(hidden[0]); fine.push(hidden[1]);
    };
    for (const [name, place] of [['x', m => { m.rotation.y = Math.PI / 2; }], ['y', m => { m.rotation.x = Math.PI / 2; }], ['z', () => {}]])
      handle(name, rings, [new THREE.TorusGeometry(RING, .0018, 8, 96)], new THREE.TorusGeometry(RING, .012, 6, 48), new THREE.TorusGeometry(RING, .004, 6, 64), place);
    const move = (shape, z) => shape.translate(0, 0, z), tip = turned => { const c = new THREE.ConeGeometry(.011, .026, 20).rotateX(Math.PI / 2); return turned ? c.rotateX(Math.PI) : c; };
    const grip = move(new THREE.CylinderGeometry(.02, .02, .115, 8).rotateX(Math.PI / 2), RING + .055);
    handle('up', handles, [move(new THREE.CylinderGeometry(.003, .003, .05, 12).rotateX(Math.PI / 2), RING + .055), move(tip(false), RING + .09), move(tip(true), RING + .02)], grip, grip);
    const ball = new THREE.Mesh(new THREE.SphereGeometry(RING * .6, 12, 8), plain(0, 0, {depthWrite: false})); ball.userData = {name: 'move'};
    handles.add(rings, ball);
    const spot = new THREE.Mesh(new THREE.RingGeometry(.012, .016, 40), plain(COLOURS.up, .9)), drop = new THREE.Line(new THREE.BufferGeometry().setFromPoints([V(), V(0, 0, 1)]), new THREE.LineBasicMaterial({color: COLOURS.up, transparent: true, opacity: .5}));
    const way = new THREE.Line(new THREE.BufferGeometry().setFromPoints([V(), V()]), new THREE.LineDashedMaterial({color: COLOURS.up, dashSize: .012, gapSize: .01}));
    way.frustumCulled = false;
    const edges = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 1, 1)), new THREE.LineBasicMaterial({color: COLOURS.up, transparent: true, opacity: .35}));
    edges.visible = false;
    frame.add(target, handles, spot, drop, way, edges); frame.visible = false;

    let arm = null, box = null, held = null, view, dirty = true, shown = null, wanted = null, last = 0, reach = 1;
    const fingers = new Map();      // every finger or button now on the canvas
    const at = V(), ray = new THREE.Plane(), spin = new THREE.Quaternion();
    const redraw = () => { dirty = true; };
    const reset = () => { view = {around: START.around, up: START.up, far: START.far, middle: V(...START.middle)}; redraw(); };

    function look() {
      const {around, up, middle} = view, far = view.far * reach;
      camera.position.set(Math.cos(up) * Math.cos(around), Math.cos(up) * Math.sin(around), Math.sin(up)).multiplyScalar(far).add(middle);
      camera.lookAt(middle); camera.updateMatrixWorld();
    }
    function fit() {
      const {clientWidth: w, clientHeight: h} = canvas; if (!w || !h) return;
      renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2)); renderer.setSize(w, h, false);
      camera.aspect = w / h; camera.updateProjectionMatrix(); reach = Math.max(1, 1.2 / camera.aspect); redraw();   // stand back in a narrow view
    }
    function settle() {
      if (!frame.visible) return;
      handles.position.copy(target.position); rings.quaternion.copy(target.quaternion);
      // Handles keep the same size on the screen, so they can be grabbed from any distance.
      handles.scale.setScalar(limit(camera.position.distanceTo(target.getWorldPosition(at)) / 1.3, .5, 1.7));
      const floor = arms.tableZ + .001, {x, y, z} = target.position;
      spot.position.set(x, y, floor); drop.position.set(x, y, floor); drop.scale.z = Math.max(z - floor, .001);
      if (arm) {
        const real = arm.grasp.getWorldPosition(at).sub(arm.frame.position), points = way.geometry.attributes.position;
        points.setXYZ(0, real.x, real.y, real.z); points.setXYZ(1, x, y, z); points.needsUpdate = true; way.computeLineDistances(); way.visible = real.distanceTo(target.position) > .015;
      }
    }
    function paint(now) {
      requestAnimationFrame(paint);
      const step = Math.min((now - last) / 70, 1); last = now;
      if (wanted) {        // glide between reports
        let left = 0;
        shown = shown ? shown.map((v, i) => { const d = wanted[i] - v; left = Math.max(left, Math.abs(d)); return v + d * step; }) : wanted.slice();
        if (left > 1e-5 || dirty) { arms.left.pose(shown.slice(0, 6), shown[12]); arms.right.pose(shown.slice(6, 12), shown[13]); dirty = true; }
      }
      if (!dirty) return;
      dirty = false; look(); scene.updateMatrixWorld(); settle(); renderer.render(scene, camera);
    }

    // Pointing. Everything below works in the arm's frame, which is only shifted from the room.
    const aim = event => {
      const r = canvas.getBoundingClientRect();
      look(); scene.updateMatrixWorld(); rayer.setFromCamera(new THREE.Vector2((event.clientX - r.left) / r.width * 2 - 1, 1 - (event.clientY - r.top) / r.height * 2), camera);
      return rayer.ray;
    };
    const onPlane = (event, normal, through) => { const hit = aim(event).intersectPlane(ray.setFromNormalAndCoplanarPoint(normal, through), V()); return hit; };
    const pixels = (from, along) => {     // how far one metre along a direction goes on the screen
      const flat = p => { p.project(camera); return V(p.x * canvas.clientWidth / 2, -p.y * canvas.clientHeight / 2, 0); };
      return flat(from.clone().addScaledVector(along, .01)).sub(flat(from.clone())).multiplyScalar(100);
    };
    function under(event) {
      if (!frame.visible) return null;
      aim(event);
      const body = rayer.intersectObjects(ghost.whole.children, false)[0], hit = rayer.intersectObjects(body ? (event.pointerType === 'touch' ? [] : fine) : pick, false)[0] || body
        || rayer.intersectObjects([ball, ...(arm ? arm.meshes.slice(-3) : [])], false)[0];
      return hit && {name: hit.object.userData.name || 'move', point: hit.point};
    }
    const light = name => { for (const {userData: {name: n, material}} of pick) { material.opacity = !name || name === 'move' || n === name ? 1 : .25; material.color.set(n === name ? 0xffffff : COLOURS[n]); } redraw(); };

    function grab(event, {name, point}) {
      const centre = target.getWorldPosition(V()), eye = rayer.ray.direction.clone();
      held = {name, id: event.pointerId, x: event.clientX, y: event.clientY, from: target.position.clone(), facing: target.quaternion.clone(), point, centre, turned: 0};
      if (name === 'move') {
        held.normal = Math.abs(eye.z) > .26 ? UP : camera.getWorldDirection(V());      // along the table, or across the screen when seen from the side
        held.start = onPlane(event, held.normal, point) || point;
      } else if (name === 'up') held.slope = pixels(centre, UP);
      else {
        held.axis = V(...['x', 'y', 'z'].map(n => +(n === name))).applyQuaternion(target.quaternion);
        held.flat = Math.abs(held.axis.dot(eye)) > .25;
        const out = point.clone().sub(centre).projectOnPlane(held.axis).normalize();
        held.out = held.flat ? onPlane(event, held.axis, centre)?.sub(centre).normalize() || out : out;
        held.slope = pixels(point, held.axis.clone().cross(out)).multiplyScalar(point.distanceTo(centre));
      }
      light(name); onGrab(name);
    }
    function pull(event) {
      const {name, slope} = held, across = V(event.clientX - held.x, event.clientY - held.y, 0), position = held.from.clone(), facing = held.facing.clone();
      if (!held.moved && across.length() < 3) return;
      held.moved = true;
      if (name === 'move') {
        const hit = onPlane(event, held.normal, held.point); if (!hit) return;
        position.add(hit.sub(held.start));
      } else if (name === 'up') position.z += across.dot(slope) / Math.max(slope.lengthSq(), (canvas.clientHeight * .25) ** 2);
      else {
        if (held.flat) {
          const out = onPlane(event, held.axis, held.centre)?.sub(held.centre).normalize(); if (!out) return;
          held.turned += Math.atan2(held.out.clone().cross(out).dot(held.axis), held.out.dot(out)); held.out = out;
        } else held.turned = across.dot(slope) / Math.max(slope.lengthSq(), 900);
        facing.premultiply(spin.setFromAxisAngle(held.axis, held.turned));
      }
      onMove(position, facing);
    }
    const letGo = () => { if (!held) return; const {moved} = held; held = null; light(null); onDrop(moved); };

    const zoom = (event, by) => {       // towards whatever is under the cursor
      const before = onPlane(event, UP, view.middle), far = limit(view.far * by, .4, 2.6), share = 1 - far / view.far;
      if (before && before.distanceTo(view.middle) < 1.2) view.middle.lerp(before, share);
      view.middle.set(limit(view.middle.x, -.1, .9), limit(view.middle.y, -.7, .7), limit(view.middle.z, -.05, .5)); view.far = far; redraw();
    };
    canvas.addEventListener('pointerdown', event => {
      if (event.button) return;
      fingers.set(event.pointerId, {x: event.clientX, y: event.clientY}); try { canvas.setPointerCapture(event.pointerId); } catch { /* already lifted */ }
      const found = fingers.size === 1 && under(event); if (found) grab(event, found);
      canvas.classList.add('holding');
    });
    canvas.addEventListener('pointermove', event => {
      const was = fingers.get(event.pointerId);
      if (!was) { if (event.pointerType !== 'touch') { const name = under(event)?.name || null; if (name !== canvas.dataset.over) { canvas.dataset.over = name || ''; light(name); onHover(name); } } return; }
      const now = {x: event.clientX, y: event.clientY};
      if (held) { if (held.id === event.pointerId) pull(event); }
      else if (fingers.size === 1 && !lost) { view.around -= (now.x - was.x) * .007; view.up = limit(view.up + (now.y - was.y) * .006, .06, 1.45); redraw(); }
      else if (fingers.size === 2 && !lost) {
        const other = [...fingers].find(([id]) => id !== event.pointerId)[1], gap = p => Math.hypot(p.x - other.x, p.y - other.y);
        zoom({clientX: (now.x + other.x) / 2, clientY: (now.y + other.y) / 2}, limit(gap(was) / Math.max(gap(now), 1), .8, 1.25));
      }
      fingers.set(event.pointerId, now);
    });
    let lost = false;        // a drag that was called off: its finger does nothing more until lifted
    const up = event => { fingers.delete(event.pointerId); if (held?.id === event.pointerId) letGo(); if (!fingers.size) { lost = false; canvas.classList.remove('holding'); } };
    canvas.addEventListener('pointerup', up); canvas.addEventListener('pointercancel', up); canvas.addEventListener('lostpointercapture', event => { if (fingers.has(event.pointerId)) up(event); });
    canvas.addEventListener('pointerleave', () => { if (!held && canvas.dataset.over) { canvas.dataset.over = ''; light(null); onHover(null); } });
    canvas.addEventListener('wheel', event => { event.preventDefault(); zoom(event, Math.exp(limit(event.deltaY * (event.deltaMode ? 16 : 1), -120, 120) * .0018)); }, {passive: false});
    canvas.addEventListener('webglcontextrestored', redraw);
    new ResizeObserver(fit).observe(canvas);
    reset(); fit(); requestAnimationFrame(paint);

    return {
      reset,
      setPose(joints, grippers) {
        if (joints?.length === 12 && joints.every(Number.isFinite)) wanted = [...joints, ...[0, 1].map(i => Number.isFinite(grippers?.[i]) ? grippers[i] : shown?.[12 + i] ?? 1)];
      },
      /** Which arm is driven ('left', 'right' or null for neither) and its allowed area. */
      setArm(name, area) {
        if (arm !== (arms[name] || null)) {
          arm = arms[name] || null; arm?.frame.add(frame);
          for (const side of ['left', 'right']) for (const mesh of arms[side].meshes) mesh.material = skin(mesh.name, !arm || arm === arms[side]);
          redraw();
        }
        if (area && JSON.stringify(area) !== JSON.stringify(box)) {
          box = area; edges.position.set(...area.map(([low, high]) => (low + high) / 2)); edges.scale.set(...area.map(([low, high]) => high - low)); redraw();
        }
      },
      /** {position, quaternion, open}, or null to hide it. */
      setTarget(want) {
        if (want) { target.position.copy(want.position); target.quaternion.copy(want.quaternion); ghost.open(want.open); }
        frame.visible = Boolean(want && arm); redraw();
      },
      showArea(on) { if (edges.visible !== on) { edges.visible = on; redraw(); } },
      /** Call off a drag in progress without counting it as a drop. */
      release() { if (held) { held = null; lost = true; light(null); } },
      /** Which way is "up the screen" along the table, to the nearest side of the room: [x, y]. */
      ahead() { const d = camera.getWorldDirection(V()); return Math.abs(d.x) > Math.abs(d.y) ? [Math.sign(d.x), 0] : [0, Math.sign(d.y)]; }
    };
  }
  return {create};
})();
