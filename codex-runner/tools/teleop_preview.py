#!/usr/bin/env python3
"""Preview the Keyboard, Drag and Numbers sites with a pretend robot: python3 tools/teleop_preview.py [port]

It answers like BluPe's teleop service (docs/teleop-sites.md) and moves a made-up fingertip at the real speeds.
There are no cameras, and the joints it reports do not move. Nothing here can reach a robot or send an email: the code
is always 123456.
"""
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import json
import math
from pathlib import Path
import sys
import threading
import time

ROOT = Path(__file__).resolve().parents[1] / 'static'
SITES = ('keyboard', 'drag', 'numbers')
BOX = dict(left=[[.0468, .7468], [-.3436, .7564], [-.0327, .7473]], right=[[.0468, .7468], [-.7564, .3436], [-.0327, .7473]])
HOME = dict(left=[.2846, .3558, .1538], right=[.2846, -.3558, .1538])
LEVEL = [0, 0, 1, 0, 1, 0, -1, 0, 0]
JOINTS = [-.0216, .8155, .5863, -.4422, -.0475, -.0093, -.02, .7997, .5954, -.3343, -.0223, -.0109]


class Pretend:
    def __init__(self):
        self.lock, self.at, self.phase, self.since = threading.RLock(), time.monotonic(), 'free', 0
        self.id, self.seq, self.arm, self.heard, self.latched = None, 0, 'left', 0, True
        self.tips = {arm: list(p) for arm, p in HOME.items()}
        self.facing, self.grips = {arm: list(LEVEL) for arm in HOME}, dict(left=1., right=1.)
        self.going = self.blocked = None

    def state(self, id=None):
        mine = self.id is not None and id == self.id
        if self.phase == 'raising' and time.monotonic() - self.since > 3:
            self.phase = 'driving'
        if self.phase == 'parking' and time.monotonic() - self.since > 3:
            self.phase, self.id = 'free', None
        on = self.phase == 'driving'
        robot = dict(joints=JOINTS, grippers=[self.grips['left'], self.grips['right']])
        if on:
            robot.update(arm=self.arm, tip_m=[round(v, 4) for v in self.tips[self.arm]], facing=self.facing[self.arm], box_m=BOX[self.arm],
                         gripper=round(self.grips[self.arm], 3), going=self.going, blocked=self.blocked, released=not self.latched)
        return dict(phase=self.phase if mine or self.phase == 'free' else 'busy', mine=mine, message='' if mine else 'Someone else is driving.',
                    seconds_left=300 - (time.monotonic() - self.since) if on else None, robot=robot)

    def send(self, m):
        now = time.monotonic(); dt, self.at = min(now - self.at, .1), now
        wants = any(m['move']) or any(m['turn']) or m.get('grip') or m.get('goal')
        if now - self.heard > .2 or m['arm'] != self.arm:
            self.latched = True
        self.heard, self.arm = now, m['arm']
        if not wants:
            self.latched, self.going = False, None
        self.blocked = None
        if self.latched:
            return
        tip, box, goal = self.tips[self.arm], BOX[self.arm], m.get('goal') or {}
        want, grip = [v * .05 * dt for v in m['move']], {'open': 1., 'close': 0.}.get(m.get('grip'), goal.get('gripper'))
        if goal.get('home'):
            goal = dict(position=HOME[self.arm], facing=LEVEL)
        if goal:
            far = [g - t for g, t in zip(goal['position'], tip)]
            size = math.hypot(*far)
            want = [v * min(1, .05 * dt / size) if size else 0 for v in far]
            self.facing[self.arm] = list(goal['facing'])
            self.going = 'arrived' if size < .001 and (grip is None or abs(self.grips[self.arm] - grip) < .02) else 'moving'
        for i, v in enumerate(want):
            new = min(max(tip[i] + v, box[i][0]), box[i][1])
            if abs(new - tip[i] - v) > 1e-9:
                self.blocked = 'edge of the allowed area'
            tip[i] = new
        if self.blocked and goal and max(abs(v) for v in want) and self.going == 'moving' and all(
                abs(min(max(g, b[0]), b[1]) - t) < .001 for g, b, t in zip(goal['position'], box, tip)):
            self.going = 'stuck'
        if grip is not None:
            self.grips[self.arm] += min(max(grip - self.grips[self.arm], -.29 * dt), .29 * dt)


ROBOT, VISITOR = Pretend(), dict(verified=False)


class Handler(SimpleHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'

    def log_message(self, *args):
        pass

    def translate_path(self, path):
        path = path.split('?')[0]
        for site in SITES:
            if path.rstrip('/') == '/skydive/' + site:
                return str(ROOT / 'teleop' / site / 'index.html')
        if path.rstrip('/') == '/skydive':
            return str(ROOT / 'teleop/index.html')
        relative = path.removeprefix('/static/')
        return str(ROOT / relative) if path.startswith('/static/') and '..' not in relative else str(ROOT / 'missing')

    def end_headers(self):
        self.send_header('Cache-Control', 'no-store')
        # The same rules as the real site, so nothing inline or from elsewhere slips in.
        self.send_header('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; media-src 'self' blob:; base-uri 'none'; frame-ancestors 'none'; form-action 'none'")
        super().end_headers()

    def answer(self, value, code=200):
        data = json.dumps(value).encode()
        self.send_response(code); self.send_header('Content-Type', 'application/json'); self.send_header('Content-Length', str(len(data)))
        self.end_headers(); self.wfile.write(data)

    def do_GET(self):
        if self.path == '/teleop/visitor/me':
            return self.answer(VISITOR)
        if self.path.startswith('/teleop/api/status'):
            with ROBOT.lock:
                return self.answer(ROBOT.state(self.path.partition('id=')[2] or None))
        super().do_GET()

    def visitor(self, name, body):
        if name == 'code':
            VISITOR.update(name=body['name'], email=body['email'], purpose='')
            return self.answer(dict(ticket='pretend'))
        if name == 'verify' and body['code'] != '123456':
            return self.answer(dict(error='That code did not match. Try again.'), 400)
        VISITOR['verified'] = name == 'verify'
        self.answer(VISITOR)

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers.get('Content-Length', 0))) or b'{}')
        if self.path.startswith('/teleop/visitor/'):
            return self.visitor(self.path.removeprefix('/teleop/visitor/'), body)
        with ROBOT.lock:
            name = self.path.removeprefix('/teleop/api/')
            if name == 'start':
                if not VISITOR['verified']:
                    return self.answer(dict(error='Verify your email before you drive.'), 401)
                VISITOR['purpose'] = body['purpose']
                if ROBOT.state()['phase'] != 'free':
                    return self.answer(dict(error='Someone else is driving.'), 409)
                ROBOT.__init__()
                ROBOT.id, ROBOT.phase, ROBOT.since = 'pretend%d' % time.time(), 'raising', time.monotonic()
                return self.answer(dict(ROBOT.state(ROBOT.id), id=ROBOT.id))
            if body.get('id') != ROBOT.id:
                return self.answer(dict(error='Your turn is over.'), 409)
            if name == 'send':
                ROBOT.send(body)
            elif name == 'end':
                ROBOT.phase, ROBOT.since = 'parking', time.monotonic()
            self.answer(ROBOT.state(body['id']))


if __name__ == '__main__':
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8801
    print(f'http://127.0.0.1:{port}/skydive/keyboard/  /skydive/drag/  /skydive/numbers/   (pretend robot)', flush=True)
    ThreadingHTTPServer(('127.0.0.1', port), Handler).serve_forever()
