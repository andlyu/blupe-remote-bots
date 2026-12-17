#!/usr/bin/env python3
"""Export the two YAM arms for the Drag site: a small binary model, and poses to check the page against.

    python3 tools/export_teleop_drag_model.py SCENE_XML GRIPPER_CAD_XML

SCENE_XML is the scene the robot drives with (scene-linear-4310-*.xml). GRIPPER_CAD_XML is i2rt's linear_4310.xml; only
the finger travel is read from it. Writes static/teleop/drag/arms.bin and tests/fixtures/teleop_drag_poses.json.
Needs mujoco and numpy. The meshes are small enough to send whole (about 0.4 MB for everything).

The robot counts positions with the arm bases at the scene's own spacing, and its collision model moves the bases (only)
to the measured one. So the page poses each arm in the robot's numbers and shifts the whole arm sideways to draw it.

arms.bin: header length (uint32, little endian), JSON header, zeros up to a multiple of 4, then for each mesh its
int16 positions (times `scale` gives metres in the body's frame), its uint16 triangles, and zeros up to a multiple of 4.
"""
import json
from pathlib import Path
import struct
import sys

import mujoco
import numpy as np

ROOT = Path(__file__).resolve().parents[1]
REAL_SPACING_M = .50        # YAM_COLLISION_BASE_SPACING_M on the robot
TABLE_Z_M = -.050           # YAM_TABLETOP_COLLISION_Z_M on the robot
PARTS = [('base', None), *[(f'link{i}', f'link{i}') for i in range(1, 6)],
         ('ee_palm', 'grasp'), ('ee_finger_a', 'grasp'), ('ee_finger_b', 'grasp')]
POSES = [[-.0216, .8155, .5863, -.4422, -.0475, -.0093, -.02, .7997, .5954, -.3343, -.0223, -.0109],
         [0.] * 12, [.4, 1.1, .9, -.2, .5, -.8, -.6, 1.4, 1.2, .3, -.7, 1.1]]


def matrix(quat):
    out = np.zeros(9); mujoco.mju_quat2Mat(out, np.asarray(quat, float)); return out.reshape(3, 3)


def finger_travel(path):
    """How far each finger moves from closed to open, in the grasp frame."""
    cad = mujoco.MjModel.from_xml_path(str(path)); places = []
    for end in (0, 1):
        data = mujoco.MjData(cad); data.qpos[:] = cad.jnt_range[:, end]; mujoco.mj_kinematics(cad, data)
        grasp = data.site('grasp_site')
        places.append([grasp.xmat.reshape(3, 3).T @ (data.body(n).xpos - grasp.xpos) for n in ('tip_left', 'tip_right')])
    return np.array(places[1]) - np.array(places[0])


def main(scene, cad):
    model = mujoco.MjModel.from_xml_path(scene); body = lambda name: model.body(name)
    assert all(model.jnt_type == mujoco.mjtJoint.mjJNT_HINGE) and not model.jnt_pos.any() and model.nq == 12
    chain = [f'link{i}' for i in range(1, 7)] + ['grasp']
    for name in chain:          # one arm is stored; the other must differ only in where it stands
        left, right = body('left_' + name), body('right_' + name)
        assert np.allclose(left.quat, right.quat) and np.allclose(left.pos - right.pos, [0, .7, 0] if name == 'link1' else 0)
    base_y = float(body('left_link1').pos[1])
    links = [dict(pos=body('left_' + n).pos.tolist(), quat=body('left_' + n).quat.tolist(),
                  axis=model.jnt_axis[body('left_' + n).jntadr[0]].tolist() if n != 'grasp' else None) for n in chain]
    links[0]['pos'][1] = 0.
    geoms = {model.mesh(model.geom_dataid[g]).name if model.geom_bodyid[g] == 0 or not model.geom(g).name else model.geom(g).name: g
             for g in range(model.ngeom) if model.geom_type[g] == mujoco.mjtGeom.mjGEOM_MESH}
    meshes, blob = [], b''
    for name, place in PARTS:
        g = geoms['left_' + name]; k = model.geom_dataid[g]
        vertices = model.mesh_vert[model.mesh_vertadr[k]:][:model.mesh_vertnum[k]].astype(float)
        faces = model.mesh_face[model.mesh_faceadr[k]:][:model.mesh_facenum[k]]
        vertices = vertices @ matrix(model.geom_quat[g]).T + model.geom_pos[g]
        if place is None:
            vertices[:, 1] -= base_y
        scale = float(np.abs(vertices).max() / 32767)
        data = np.round(vertices / scale).astype('<i2').tobytes() + faces.astype('<u2').tobytes()
        meshes.append(dict(name=name, link=-1 if place is None else chain.index(place), vertices=len(vertices), triangles=len(faces), scale=scale))
        blob += data + b'\0' * (-len(data) % 4)
    travel = finger_travel(cad)
    for mesh, move in zip(meshes[-2:], travel):
        mesh['travel'] = np.round(move, 6).tolist()
    header = json.dumps(dict(base_y=base_y, real_base_y=REAL_SPACING_M / 2, table_z=TABLE_Z_M, links=links, meshes=meshes), separators=(',', ':')).encode()
    header += b' ' * (-len(header) % 4)
    out = ROOT / 'static/teleop/drag/arms.bin'
    out.write_bytes(struct.pack('<I', len(header)) + header + blob)

    data, checks = mujoco.MjData(model), []
    lower, upper = model.jnt_range.T
    rng = np.random.default_rng(4310)
    for joints in POSES + [(lower + (upper - lower) * rng.random(12)).round(4).tolist() for _ in range(9)]:
        data.qpos[:] = joints; mujoco.mj_kinematics(model, data)
        checks.append(dict(joints=joints, **{arm: dict(tip_m=data.body(arm + '_grasp').xpos.round(7).tolist(),
                                                       facing=data.body(arm + '_grasp').xmat.round(7).tolist()) for arm in ('left', 'right')}))
    (ROOT / 'tests/fixtures/teleop_drag_poses.json').write_text(json.dumps(dict(scene=Path(scene).name, poses=checks), indent=1) + '\n')
    print(f'{out.stat().st_size} bytes, {sum(m["triangles"] for m in meshes)} triangles per arm, fingers travel {travel.round(4).tolist()}')


if __name__ == '__main__':
    main(*sys.argv[1:])
