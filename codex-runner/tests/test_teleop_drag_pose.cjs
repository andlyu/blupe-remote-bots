// The Drag site's arms must stand where MuJoCo puts them: within 1 mm and 0.5 degrees, for both arms.
const assert = require('node:assert'), fs = require('node:fs'), path = require('node:path'), test = require('node:test');
const site = path.join(__dirname, '../static/teleop/drag/');
const warn = console.warn; console.warn = () => {};          // three-r160.min.js announces that this build will go away
const THREE = require(site + 'three-r160.min.js'); console.warn = warn;
const YamArms = require(site + 'arms.js');
const file = fs.readFileSync(site + 'arms.bin'), buffer = file.buffer.slice(file.byteOffset, file.byteOffset + file.length);
const {poses} = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/teleop_drag_poses.json')));
const arms = YamArms.build(THREE, buffer, () => new THREE.MeshBasicMaterial());

test('both arms match MuJoCo at every pose', () => {
  let far = 0, turned = 0;
  for (const pose of poses) for (const [name, start] of [['left', 0], ['right', 6]]) {
    const arm = arms[name]; arm.pose(pose.joints.slice(start, start + 6), 1); arm.frame.updateMatrixWorld(true);
    const inFrame = arm.frame.matrixWorld.clone().invert().multiply(arm.grasp.matrixWorld), tip = new THREE.Vector3().setFromMatrixPosition(inFrame);
    const want = new THREE.Matrix4().set(...pose[name].facing.flatMap((v, i) => i % 3 === 2 ? [v, 0] : [v]), 0, 0, 0, 1);
    const angle = new THREE.Quaternion().setFromRotationMatrix(inFrame).angleTo(new THREE.Quaternion().setFromRotationMatrix(want));
    far = Math.max(far, tip.distanceTo(new THREE.Vector3(...pose[name].tip_m))); turned = Math.max(turned, angle * 180 / Math.PI);
  }
  console.log(`${poses.length} poses, both arms: at most ${(far * 1000).toFixed(5)} mm and ${turned.toFixed(5)} degrees off`);
  assert(poses.length >= 10 && far < .001 && turned < .5);
});

test('the known pose and the real distance between the arms', () => {
  arms.left.pose(poses[0].joints.slice(0, 6), 1); arms.left.frame.updateMatrixWorld(true);
  const tip = new THREE.Vector3().setFromMatrixPosition(arms.left.grasp.matrixWorld);
  assert(tip.distanceTo(new THREE.Vector3(.2846, .3558 - .10, .1538)) < .0005);      // drawn 10 cm further in than the robot's number
  assert(Math.abs(arms.baseY * 2 - .50) < 1e-9);
});

test('the fingers open apart', () => {
  const gap = open => { arms.left.pose([0, 0, 0, 0, 0, 0], open); const [a, b] = arms.left.meshes.slice(-2); return a.position.y - b.position.y; };
  assert(Math.abs(gap(0)) < 1e-9 && Math.abs(gap(1) - .095) < 1e-4);
});
