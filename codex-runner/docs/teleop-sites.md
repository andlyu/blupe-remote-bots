# The Keyboard, Drag and Numbers sites

Three static sites at `/skydive/keyboard/`, `/skydive/drag/` and `/skydive/numbers/`, each in its own folder under
`static/teleop/`. They share `drive.js` (cameras, taking a turn, sending) and `drive.css`. Production adds the reader for
the cameras (`/synchronized-hd/reader.js`) and serves `/teleop/api/*` from `apps/blupe_web/teleop_drive.py` in blupe-evals.
The page rules allow only files from this site: no inline scripts or styles, no other hosts.

Preview with a pretend robot: `python3 tools/teleop_preview.py 8801`. Nothing in it can reach a robot.

## Using drive.js

```html
<link rel="stylesheet" href="/static/research/gallery.css"><link rel="stylesheet" href="/static/teleop/drive.css">
<script src="/synchronized-hd/reader.js" defer></script><script src="/static/teleop/drive.js" defer></script>
<script src="/static/teleop/numbers/numbers.js" defer></script>
```

```js
Teleop.cameras(element, ['observer', 'left', 'top', 'right']);   // or fewer views
const drive = Teleop.connect({bar, wish, onHold, onState});
```

- `bar`: an empty element; it gets Start, Stop and park, the arm switch, the status line and the time left.
- `wish()`: asked 30 times a second while driving. Return what is wanted *now*: `{move, turn, grip}`, or `{goal}`, or `{}`.
- `onHold(why)`: the arm is holding. Drop what you want, so `wish()` returns `{}` until the person acts again.
  It is called on a slow or lost connection, a hidden tab, lost focus, an arm change, and when driving starts or ends.
- `onState(state)`: `{phase, mine, seconds_left, message, robot}` after every answer.
  `phase` is connecting, closed, busy, free, raising, driving, parking or holding.
- `bothArms: true` hides the arm switch, for a page that shows both arms and calls `drive.setArm(name)` itself. The robot still
  moves one arm at a time and describes only that one.
- `drive.arm`, `drive.driving()`, `drive.state`, `drive.hold(why)`, `drive.setArm(name)`.

Start driving first asks for a name, an email and "What are you trying to do?", and checks the email with a six-digit code.
`drive.js` does this for every page, so a page needs no code for it. A browser is remembered for 30 days; after that only the last
question is asked. In production `apps/blupe_web/teleop_visitors.py` in blupe-evals answers `/teleop/visitor/*`, and the
robot cannot be started without it. In the preview the code is 123456.

## What the robot understands

Lengths are metres in the robot's room: x forward, y left, z up. Speeds are the robot's own: 5 cm/s, 29°/s.

- `move`: forward, left, up, each -1, 0 or 1. `turn`: the same about the gripper's own axes: x out of its underside,
  y to its left, z the way it points. `grip`: `'open'`, `'close'` or null.
- `goal`: `{position: [x, y, z], facing: [9 numbers], gripper: 0..1 or null}`, or `{home: true}` for the start pose.
  Instead of move, turn and grip, never beside them. `facing` is the gripper's rotation matrix, row by row: its columns
  are the gripper's x, y and z axes in the room. Level and pointing forward is `[0,0,1, 0,1,0, -1,0,0]`.
- The robot moves only while messages keep coming. 0.2 s of silence holds it, and it stays so until it hears a message
  that wants nothing.

`state.robot`, while driving: `arm`, `tip_m`, `facing` (as above), `gripper` 0 closed to 1 open, `box_m` (allowed lowest
and highest x, y, z), `blocked` (why it cannot go further, or null), and `going`: `moving`, `arrived`, `stuck` (as close as
it can get) or null without a goal. Always, when known: `joints` (left six, then right six, radians) and `grippers`.
