"""One-run, local-only comparison capture. Never changes a result or command."""
import json
import os
from pathlib import Path
import queue
import threading
import time

ROOT = Path(f'/run/user/{os.getuid()}/blupe-dream-guard-comparison')
ARMED = ROOT / 'armed'
THREAD_FIELD = '_yam_dream_comparison_checks_v1'
ACTION_PARTS = tuple(
    f'action.{side}_{part}' for side in ('left', 'right')
    for part in ('eef_xyz', 'eef_rot6', 'grip', 'arm')
)
CHUNKS = ('q_l_chunk','q_r_chunk')
WAYPOINTS = ('step_id','left_joints_deg','right_joints_deg','left_gripper','right_gripper')
_PENDING = queue.Queue(maxsize=64)
_WRITE_STARTED = False


def _write_rows():
    count = 0
    while count < 160:
        kind, row = _PENDING.get()
        try:
            path = ROOT / f'{kind}.jsonl'
            data = (json.dumps(row, separators=(',', ':'), allow_nan=False) + '\n').encode()
            if len(data) <= 512_000:
                fd = os.open(path, os.O_WRONLY|os.O_CREAT|os.O_APPEND|os.O_NOFOLLOW, 0o600)
                try:
                    os.write(fd, data)
                finally:
                    os.close(fd)
        except Exception:
            pass  # Telemetry must have no effect on execution or validation.
        count += 1


def _record(kind, row):
    global _WRITE_STARTED
    try:
        if not _WRITE_STARTED:
            threading.Thread(target=_write_rows, name='dream-guard-comparison', daemon=True).start()
            _WRITE_STARTED = True
        _PENDING.put_nowait((kind,row))
    except Exception:
        pass


def _matches(task):
    try:
        if not isinstance(task,str) or not ARMED.is_file():
            return False
        expected = ARMED.read_text().strip()
        return bool(expected) and task.split('\n',1)[0].strip() == expected
    except OSError:
        return False


def _action(action, keys):
    result={}
    if not isinstance(action,dict):
        return result
    for key in keys:
        value = action.get(key)
        if value is None:
            continue
        if hasattr(value,'tolist'):
            value = value.tolist()
        if isinstance(value,(list,tuple)) and len(value)<=256:
            result[key] = value
    return result


def install_ik_tap(client):
    try:
        ik = getattr(getattr(client,'_policy',None),'_ik',None)
        if ik is None or getattr(ik,'_yam_compare_v1',False):
            return
        original=ik.solve

        def observe_solve(action,*args,**kwargs):
            trace=getattr(threading.current_thread(),'_yam_dream_comparison_prediction_v1',None)
            if trace is not None:
                try:
                    trace['model_eef'] = _action(action.get('per_key'),ACTION_PARTS)
                    trace['model_joint_head'] = _action(action,CHUNKS)
                except Exception:
                    pass
            result=original(action,*args,**kwargs)
            if trace is not None:
                try:
                    trace['ik_joint_chunk'] = _action(result,CHUNKS)
                except Exception:
                    pass
            return result

        ik.solve=observe_solve
        ik._yam_compare_v1=True
    except Exception:
        pass


def predict(get_action, command):
    kwargs={'commanded':command.get('commanded')}
    try:
        prompt=command['ticks'][-1]['observation']['prompt']
    except (KeyError,IndexError,TypeError):
        prompt=None
    if not _matches(prompt):
        return get_action(**kwargs)
    thread=threading.current_thread()
    row={'first_step_id':command.get('first_step_id'),'started_at':time.time()}
    thread._yam_dream_comparison_prediction_v1=row
    try:
        result=get_action(**kwargs)
        try:
            row['sdk_joint_chunk']=_action(result,CHUNKS)
        except Exception:
            pass
        return result
    finally:
        del thread._yam_dream_comparison_prediction_v1
        row['ended_at']=time.time()
        _record('sdk',row)


def native(handler,payload,enabled,task):
    if not enabled or not _matches(task):
        return handler(payload)
    thread=threading.current_thread()
    checks=[]
    setattr(thread,THREAD_FIELD,checks)
    response=None
    try:
        response=handler(payload)
        return response
    finally:
        delattr(thread,THREAD_FIELD)
        try:
            waypoints=[{k:point[k] for k in WAYPOINTS if k in point} for point in payload.get('waypoints',[])[:256]]
            receipts=[]
            for r in response or []:
                receipts.append({k:r[k] for k in ('status','code','step_id','details') if k in r})
            _record('native',dict(episode_id=payload.get('episode_id'),trajectory_id=payload.get('trajectory_id'),
                recorded_at=time.time(),cadence_hz=payload.get('cadence_hz'),
                waypoints=waypoints,checked=checks,receipts=receipts))
        except Exception:
            pass
