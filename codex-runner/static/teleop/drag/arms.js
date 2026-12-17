// The two real arms, read from arms.bin and posed from the joints the robot reports.
// arms.bin comes from tools/export_teleop_drag_model.py; tests/test_teleop_drag_pose.cjs checks the poses against MuJoCo.
(root => {
  'use strict';

  function read(buffer) {
    const length = new DataView(buffer).getUint32(0, true), header = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 4, length)));
    let at = 4 + length;
    for (const mesh of header.meshes) {
      const whole = new Int16Array(buffer, at, mesh.vertices * 3); at += whole.byteLength;
      mesh.corners = new Uint16Array(buffer, at, mesh.triangles * 3); at += mesh.corners.byteLength; at += -at & 3;
      mesh.positions = Float32Array.from(whole, v => v * mesh.scale);
    }
    return header;
  }

  // Smooth across gentle curves, sharp across real edges: each corner averages the faces around it that nearly agree.
  function geometry(THREE, {positions, corners}) {
    const faces = corners.length / 3, normals = new Float32Array(faces * 3), around = new Map(), key = new Array(positions.length / 3);
    for (let v = 0; v < key.length; v++) key[v] = [0, 1, 2].map(i => Math.round(positions[v * 3 + i] * 2e4)).join();
    const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
    for (let f = 0; f < faces; f++) {
      a.fromArray(positions, corners[f * 3] * 3); b.fromArray(positions, corners[f * 3 + 1] * 3); c.fromArray(positions, corners[f * 3 + 2] * 3);
      b.sub(a).cross(c.sub(a)).normalize().toArray(normals, f * 3);
      for (let i = 0; i < 3; i++) { const k = key[corners[f * 3 + i]]; if (!around.has(k)) around.set(k, []); around.get(k).push(f); }
    }
    const place = new Float32Array(corners.length * 3), normal = new Float32Array(corners.length * 3);
    for (let n = 0; n < corners.length; n++) {
      const f = Math.floor(n / 3); a.fromArray(normals, f * 3); c.set(0, 0, 0);
      for (const other of around.get(key[corners[n]])) if (a.dot(b.fromArray(normals, other * 3)) > .8) c.add(b);
      (c.lengthSq() ? c.normalize() : a).toArray(normal, n * 3);
      place.set(positions.subarray(corners[n] * 3, corners[n] * 3 + 3), n * 3);
    }
    const out = new THREE.BufferGeometry();
    out.setAttribute('position', new THREE.BufferAttribute(place, 3)); out.setAttribute('normal', new THREE.BufferAttribute(normal, 3));
    return out;
  }

  /** {left, right, gripper(material)}. Each arm has `frame`, `grasp`, `meshes` and `pose(six joints, gripper 0..1)`.
   *  Inside `frame` every length is the robot's own number. The robot counts the two arms as further apart than
   *  they stand, so `frame` itself is shifted sideways to draw them where they really are. */
  function build(THREE, buffer, material) {
    const model = read(buffer), turn = new THREE.Quaternion();
    for (const mesh of model.meshes) mesh.geometry = geometry(THREE, mesh);
    const group = link => { const g = new THREE.Group(); if (link) { g.position.fromArray(link.pos); g.quaternion.set(link.quat[1], link.quat[2], link.quat[3], link.quat[0]); } return g; };
    const slide = (fingers, open) => { for (const {object, travel} of fingers) object.position.fromArray(travel).multiplyScalar(Math.min(Math.max(open, 0), 1)); };

    function arm(side) {
      const frame = group(), base = group(), meshes = [], fingers = [];
      frame.position.y = side * (model.real_base_y - model.base_y); base.position.y = side * model.base_y; frame.add(base);
      let parent = base;
      const links = model.links.map(link => { const g = group(link); parent.add(g); parent = g; return {g, rest: g.quaternion.clone(), axis: link.axis && new THREE.Vector3(...link.axis)}; });
      for (const mesh of model.meshes) {
        const object = new THREE.Mesh(mesh.geometry, material(mesh.name)); object.name = mesh.name;
        (mesh.link < 0 ? base : links[mesh.link].g).add(object); meshes.push(object);
        if (mesh.travel) fingers.push({object, travel: mesh.travel});
      }
      const pose = (joints, open) => {
        links.forEach(({g, rest, axis}, i) => { if (axis) g.quaternion.copy(rest).multiply(turn.setFromAxisAngle(axis, joints[i])); });
        if (open != null) slide(fingers, open);
      };
      return {frame, grasp: links.at(-1).g, meshes, pose};
    }
    function gripper(skin) {
      const whole = group(), fingers = [];
      for (const mesh of model.meshes.filter(m => m.name.startsWith('ee_'))) {
        const object = new THREE.Mesh(mesh.geometry, skin); whole.add(object);
        if (mesh.travel) fingers.push({object, travel: mesh.travel});
      }
      return {whole, open: value => slide(fingers, value)};
    }
    return {left: arm(1), right: arm(-1), gripper, tableZ: model.table_z, baseY: model.real_base_y};
  }
  root.YamArms = {read, build};
  if (typeof module !== 'undefined') module.exports = root.YamArms;
})(typeof window === 'undefined' ? globalThis : window);
