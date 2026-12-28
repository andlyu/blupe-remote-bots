"""Lease-bound Dream loop inside the existing physical operator process.

The installed operator still owns validation, execution, recording and Stop.
Only direct trajectory acknowledgements are consumed here; observations and
all station/session messages continue through its existing Session API client.
"""
from copy import deepcopy
from collections import deque
import math
import threading
import time
import uuid

from .controller_dream import NativeControllerDream
from .controller_executor import ROBOHOUSE
from .dream_diagnostics import prediction_message
from .dream_policy import DreamWorkerUnavailable
from .dream_worker_pool import DreamWorkerPool
from .controller_models import ROBOTS
from .providers import PolicyComplete
from .session import command_budget

CONTEXT = ('session_id', 'episode_id', 'lease_id')
TERMINAL = {'completed', 'cancelled', 'failed'}
NATIVE_FAILURE_CODES = {
    'operator_not_authorized', 'authority_revoked', 'command_in_flight',
    'trajectory_id_conflict', 'position_fetch_busy', 'safety_guardrails_unavailable',
    'workspace_return_failed', 'left_tip_outside_workspace', 'right_tip_outside_workspace',
    'adjacent_delta_limit', 'joint_velocity_limit', 'joint_settle_timeout',
    'predicted_collision', 'collision_checker_failed', 'collision_checker_unavailable',
    'forward_kinematics_failed', 'forward_kinematics_unavailable', 'physical_execution_failure',
    'invalid_dispatched_at', 'invalid_gateway_time', 'invalid_trajectory_cadence',
    'invalid_trajectory_id', 'invalid_trajectory_payload', 'invalid_trajectory_type',
    'invalid_waypoint', 'lease_mismatch', 'missing_trajectory_fields', 'missing_waypoint_fields',
    'noncontiguous_step_id', 'stale_trajectory', 'future_trajectory', 'empty_trajectory',
    'trajectory_too_long', 'unexpected_trajectory_fields', 'unexpected_waypoint_fields',
    'unsupported_trajectory_cadence', 'unsupported_trajectory_schema',
    *{f'{prefix}joint_{joint}_outside_limits' for prefix in ('', 'start_') for joint in range(12)},
    *{f'{side}_gripper_delta_limit' for side in ('left', 'right')},
    *{f'invalid_{side}_{field}' for side in ('left', 'right') for field in ('joints', 'gripper', 'gripper_start')},
}


def prediction_reason(error, trace):
    """Classify local failures without publishing exception messages or locals."""
    if isinstance(error, DreamWorkerUnavailable):
        return 'worker_timeout' if error.reason == 'worker_timeout' else 'worker_recovery'
    if isinstance(error, RuntimeError):
        if str(error) in ('Dream does not own an active controller lease',
                          'Dream lease changed during prediction; result discarded'):
            return 'lease_changed'
        if str(error) == 'Dream controller identity changed':
            return 'identity_changed'
        if str(error) == 'Dream worker timed out':
            return 'worker_timeout'
    if any('.controller_dream.observation:' in frame for frame in trace):
        return 'station_feedback'
    if any('.dream_policy.call:' in frame for frame in trace):
        return 'worker_failure'
    if any(frame.startswith(('remote_yam.dream_policy.action_waypoints:',
                             'remote_yam.dream_policy.motion_limited_waypoints:')) for frame in trace):
        return 'invalid_trajectory'
    return 'prediction_failed'


def workspace_held(row):
    result = row.get('result') or {}
    details = result.get('details') or {}
    points = row['payload']['waypoints']
    last = points[-1]['step_id']
    return (result.get('code') in {'left_tip_outside_workspace', 'right_tip_outside_workspace'}
        and details.get('recoverable') is True and details.get('workspace_recovery') == 'held'
        and details.get('hold') == 'measured_position' and details.get('next_step_id') == last + 1
        and type(details.get('executed_waypoints')) is int
        and details['executed_waypoints'] == row['progress']
        and ((result.get('status') == 'rejected' and not row['accepted'] and row['progress'] == 0)
             or (result.get('status') == 'aborted' and row['accepted']
                 and result.get('step_id') == min(points[0]['step_id'] + row['progress'], last))))


# The native guard accepts targets this far past a joint limit (its Home rounding).
JOINT_LIMIT_TOLERANCE_RAD = .001
# A limited joint stops a little inside, so settling error cannot leave the arm
# past the limit, where the guard would refuse every following move.
JOINT_LIMIT_CLEARANCE_RAD = .02
# Refusals about where a target is, not about feedback, authority or the checks.
# The controller already repairs or holds moves that leave the workspace.
PATH_LIMIT_CODES = {'predicted_collision', 'adjacent_delta_limit', 'joint_velocity_limit',
                    *{f'joint_{joint}_outside_limits' for joint in range(12)}}
POSITION_KEYS = ('left_joints_deg', 'right_joints_deg', 'left_gripper', 'right_gripper')


def limit_joints(points, lower, upper):
    """Stop joints at their limits; the native guard still checks every result.

    Only joints with a target the guard would refuse are changed. Returns the
    points and a short name for each limit that was reached.
    """
    points, reached = deepcopy(points), []
    for joint, (lo, hi) in enumerate(zip(lower, upper)):
        side, index = ('left', 'right')[joint // 6], joint % 6
        key = side + '_joints_deg'
        values = [math.radians(point[key][index]) for point in points]
        below = min(values) < lo - JOINT_LIMIT_TOLERANCE_RAD
        above = max(values) > hi + JOINT_LIMIT_TOLERANCE_RAD
        if not (below or above):
            continue
        clearance = min(JOINT_LIMIT_CLEARANCE_RAD, (hi - lo) / 2)
        for point, value in zip(points, values):
            limited = max(value, lo + clearance) if below else value
            limited = min(limited, hi - clearance) if above else limited
            if limited != value:
                point[key][index] = math.degrees(limited)
        for hit, bound, name in ((below, lo, 'lower'), (above, hi, 'upper')):
            if hit:
                reached.append(f'{side} joint {index + 1} {name} limit {math.degrees(bound):.1f} deg')
    return points, reached


def path_limited(row):
    """A move the guard stopped at a safe place: nothing sent, or a held prefix."""
    result, points = row.get('result') or {}, row['payload']['waypoints']
    if result.get('code') not in PATH_LIMIT_CODES or row['error']:
        return False
    if result.get('status') == 'rejected':
        return not row['accepted'] and row['progress'] == 0
    return (result.get('status') == 'aborted' and row['accepted'] and row['progress'] < len(points)
            and result.get('step_id') == points[row['progress']]['step_id'])


class DreamControllerExecutor:
    guarded_native_dream_protocol = 1

    def __init__(self, operator, *, robot_id, credentials, python, directory,
                 pool_factory=DreamWorkerPool, native_factory=NativeControllerDream,
                 model_runtime=None,
                 **adapter_settings):
        if robot_id not in (ROBOTS if model_runtime else {ROBOHOUSE}) or operator.api_client.jetson_id != robot_id:
            raise ValueError('Executor requires the installed controller identity')
        self.operator = operator
        self.model_runtime, self.model_id = model_runtime, None
        self.selection = None
        self.settings = dict(robot_id=robot_id, credentials=credentials, python=python,
                             directory=directory, **adapter_settings)
        self.native_factory = native_factory
        self.pool = model_runtime or pool_factory(python, credentials, directory)
        dream_pool = model_runtime.dream_pool if model_runtime else self.pool
        bind_bounds = getattr(dream_pool, 'configure_joint_bounds', None)
        if callable(bind_bounds):
            config = operator._safety_guardrails._config
            bind_bounds(config.joint_lower_rad, config.joint_upper_rad)
        self.lock = threading.RLock()
        self.cancelled = threading.Event()
        self.thread = None
        self.native = None
        self.prepared = None
        self.context = None
        self.state = 'idle'
        self.packets = self.waypoints = 0
        self.predictions = self.predicted_waypoints = 0
        self.limited_packets, self.last_limit = 0, None
        self.trajectory = None
        self.failure = None
        self.provider_failure = None
        self.observation_status = None
        self.provider_retry = None
        self.owned_receipts = deque(maxlen=8192)
        self._send = operator.api_client.send
        operator.api_client.send = self.send
        self.preparation_done = threading.Event()
        threading.Thread(target=self._prime, daemon=True, name='controller-dream-prepare').start()

    def _prime(self):
        try:
            self.pool.prime()
        except Exception:
            pass  # Readiness is exposed by pool.status(), without raw SDK errors.
        finally:
            self.preparation_done.set()

    def prepare(self, payload):
        """Call only after the original operator accepts prepare_session."""
        self.cancel()
        with self.lock:
            self.prepared = deepcopy(payload)

    def _owns(self, context):
        op = self.operator
        with op.lock:
            return (tuple(getattr(op, 'api_' + key) for key in CONTEXT) == context
                    and op.api_authorized and op.mode == 'API_ACTIVE')

    def status(self):
        with self.lock:
            return dict(state=self.state, packets=self.packets, waypoints=self.waypoints,
                        predictions=self.predictions, predicted_waypoints=self.predicted_waypoints,
                        limited_packets=self.limited_packets, last_limit=self.last_limit,
                        failure=deepcopy(self.failure),
                        provider_retry=deepcopy(self.provider_retry),
                        observation_status=deepcopy(self.observation_status),
                        worker=self.pool.status(),
                        **({'model_id': self.model_id} if self.model_runtime else {}))

    def request(self, payload):
        model_id = None
        if self.model_runtime:
            if payload.get('executor') == 'dream_one' and payload.get('payload') == {}:
                model_id = 'dream_one'
            elif (payload.get('executor') == 'controller' and isinstance(payload.get('payload'), dict)
                  and set(payload['payload']) in ({'model_id'}, {'model_id', 'custom_endpoint', 'model'})):
                model_id = payload['payload']['model_id']
            else:
                raise ValueError('Select an installed controller model')
            spec = self.model_runtime.select(model_id)
            selection = deepcopy(payload['payload'])
            if spec.get('user_endpoint'):
                from .controller_custom import validate_custom
                from .model_catalog import model_id as validate_model
                selection['custom_endpoint'] = validate_custom(selection.get('custom_endpoint'))
                selection['model'] = validate_model(selection.get('model'))
            elif set(selection) - {'model_id'}:
                raise ValueError('A predefined controller model cannot be overridden')
        if ((not self.model_runtime and (payload.get('executor') != 'dream_one' or payload.get('payload') != {}))
                or payload.get('operation') not in {'start', 'predict', 'status'}):
            raise ValueError('Unsupported Dream request')
        context = tuple(payload.get(key) for key in CONTEXT)
        expiry = payload.get('expires_at')
        if (not all(isinstance(v, str) and v for v in context)
                or type(expiry) not in (float, int) or not math.isfinite(expiry)
                or expiry <= time.time() or not self._owns(context)):
            raise ValueError('Dream request has no current controller lease')
        with self.lock:
            already_started = self.context == context
        if payload['operation'] == 'start' and not already_started:
            with self.operator.lock:
                observation = self.operator._api_observation_locked()
            if observation.get('homed') is not True or observation.get('settled') is not True:
                raise ValueError('Wait for the normal settled Home observation')
        with self.lock:
            if self.context == context and self.model_runtime and (self.model_id != model_id or self.selection != selection):
                raise ValueError('This lease already belongs to another controller model')
            if payload['operation'] == 'status':
                if self.context != context:
                    raise ValueError('Dream has not started for this lease')
                return self.status()
            if self.context == context:
                # A new HTTP request ID must not start a second policy loop.
                return self.status()
            if self.thread and self.thread.is_alive():
                raise ValueError('Previous Dream worker is still releasing its lease')
            prepared = self.prepared
            if (not prepared or tuple(prepared.get(k) for k in CONTEXT) != context
                    or not isinstance(prepared.get('task'), str) or not prepared['task'].strip()
                    or prepared.get('provider') not in (None, '', spec['provider'] if self.model_runtime else 'dream')):
                raise ValueError('Dream requires the current session task')
            self.context = context
            self.model_id = model_id
            self.selection = selection if self.model_runtime else None
            self.cancelled = threading.Event()
            self.state = 'preparing'
            self.packets = self.waypoints = 0
            self.predictions = self.predicted_waypoints = 0
            self.limited_packets, self.last_limit = 0, None
            self.failure = None
            self.provider_failure = None
            self.observation_status = None
            self.provider_retry = None
            self.trajectory = None
            self.thread = threading.Thread(target=self._run,
                args=(deepcopy(prepared), payload['operation'] == 'predict'),
                daemon=True, name='controller-dream')
            self.thread.start()
            return self.status()

    def cancel(self):
        # Stop never waits for an HTTP/SDK request or worker cleanup.
        with self.lock:
            self.cancelled.set()
            if self.native:
                self.native.cancel.set()

    def _cancelled(self):
        return self.cancelled.is_set() or not self._owns(self.context)

    def _interaction(self, kind, message, **details):
        states = {'camera_retry': 'retrying', 'camera_failure': 'failed',
                  'camera_recovered': 'recovered', 'observation_retry': 'retrying',
                  'observation_failure': 'failed', 'observation_recovered': 'recovered'}
        if kind in states:
            if self.model_id not in (None, 'dream_one', 'dream_flash'):
                return
            fields = {'observation', 'observation_source', 'observed_at', 'jetson_id',
                      'camera_capture', 'camera_roles', 'camera_left', 'camera_top', 'camera_right',
                      'left_joints_deg', 'right_joints_deg', 'left_gripper', 'right_gripper'}
            field = details.get('field')
            camera = details.get('camera')
            if not isinstance(field, str) or field not in fields:
                field = 'camera_' + camera if isinstance(camera, str) and camera in {'left', 'top', 'right'} else 'observation'
            state = states[kind]
            if kind == 'camera_failure' and details.get('retryable') is True:
                state = 'retrying'  # The Dream collector still owns bounded recovery.
            diagnostic = dict(state=state, field=field)
            status = details.get('http_status')
            if type(status) is int and 400 <= status <= 599:
                diagnostic['http_status'] = status
            cause = details.get('cause')
            if isinstance(cause, str) and cause in {'TimeoutError', 'URLError', 'HTTPError', 'RuntimeError', 'ValueError', 'OSError',
                         'ConnectionError', 'ConnectionResetError', 'ConnectionRefusedError',
                         'RemoteDisconnected', 'SSLError', 'SSLCertVerificationError', 'IncompleteRead'}:
                diagnostic['cause'] = cause
            with self.lock:
                self.observation_status = diagnostic
        if (kind == 'model_progress' and details.get('reason') == 'pool_full'
                and details.get('retry_after_s') == 3):
            with self.lock:
                self.provider_retry = dict(reason='pool_full', retry_after_s=3)
        if kind == 'model_failure':
            # DreamWorker.error_response already sanitizes these status fields.
            # Never retain its message, model payload, URLs or protocol locals.
            diagnostic = {key: details.get(key) for key in ('code', 'reason', 'phase',
                'protocol_category', 'http_status', 'cause_type', 'transport_stage')}
            types = {'DreamError', 'DreamConfigError', 'DreamBadRequest', 'DreamObservationError',
                'DreamActionError', 'DreamTimeout', 'DreamProtocolError', 'DreamServerError',
                'DreamAuthError', 'DreamSessionExpired', 'RuntimeError', 'ValueError', 'TimeoutError'}
            diagnostic['error_type'] = details.get('error_type') if details.get('error_type') in types else 'other'
            with self.lock:
                self.provider_failure = diagnostic

    def _run(self, prepared, predict_only):
        native = None
        try:
            while not self.preparation_done.wait(.05):
                if self._cancelled():
                    return
            if self._cancelled():
                return
            if not self.pool.status()['ready']:
                raise RuntimeError('Dream worker preparation failed')
            if self.model_runtime:
                native = self.model_runtime.native(self.operator, self.model_id,
                    dispatch=self._dispatch, cameras=self.settings.get('cameras'),
                    custom_endpoint=self.selection.get('custom_endpoint'), custom_model=self.selection.get('model'))
            else:
                native = self.native_factory(self.operator, **self.settings,
                    worker_factory=self.pool.factory, dispatch=self._dispatch)
            native.adapter.interaction_sink = self._interaction
            native.adapter.cancelled = self._cancelled
            with self.lock:
                self.native = native
            duration = prepared.get('run_duration_s', 120)
            configure = getattr(native.adapter, 'configure_run_duration', None)
            if callable(configure):
                configure(duration)
            # Retain each adapter's own preparation and checkpoint/CUDA checks.
            prepare = getattr(native.adapter, 'prepare_before_session', None)
            if callable(prepare):
                prepare(prepared['task'])
            elif callable(getattr(native.adapter, 'start_preparation', None)):
                native.adapter.start_preparation(self._cancelled)
                native.adapter.wait_ready(self._cancelled)
            while not self._cancelled():
                with self.operator.lock:
                    budget_reached = self.operator.api_last_step + 1 >= getattr(native.adapter,
                        '_max_commands', command_budget(prepared.get('provider', ''), duration))
                if budget_reached:
                    with self.lock:
                        self.state = 'completed'
                    return
                with self.lock:
                    self.state = 'predicting'
                    self.provider_failure = None
                try:
                    points = native.predict(prepared['task'])
                except PolicyComplete:
                    with self.lock:
                        self.state = 'completed'
                    return
                if self._cancelled():
                    return
                with self.lock:
                    self.provider_retry = None
                    self.predictions += 1
                    self.predicted_waypoints += len(points)
                if predict_only or not points:
                    with self.lock:
                        self.state = 'completed'
                    return
                with self.lock:
                    self.state = 'executing'
                native.submit()
                with self.lock:
                    self.packets += 1
                executed = self._wait_trajectory(native)
                if self._cancelled():
                    return
                with self.lock:
                    self.waypoints += executed
        except Exception as error:
            if not self._cancelled():
                with self.lock:
                    # An earlier completed packet cannot diagnose the next prediction.
                    result = {} if self.state == 'predicting' else (self.trajectory or {}).get('result') or {}
                    self.failure = dict(stage=self.state,
                        error_type=type(error).__name__ if type(error) in
                            (RuntimeError, ValueError, TypeError, KeyError, AttributeError) else 'other',
                        native_status=result.get('status') if result.get('status') in
                            {'rejected', 'aborted', 'completed'} else None,
                        native_code=result.get('code') if result.get('code') in NATIVE_FAILURE_CODES else None)
                    # Only fixed local checks become public diagnostics. Never
                    # retain arbitrary exception text, images or model payloads.
                    reasons = {
                        'Invalid native Dream receipt order': 'invalid_receipt_order',
                        'Incomplete native Dream execution evidence': 'incomplete_execution_evidence',
                        'Invalid native workspace replacement': 'invalid_workspace_replacement',
                        'Missing finite native final joints': 'missing_final_joints',
                        'Native controller rejected Dream packet': 'native_packet_rejected',
                        'Native Dream completion timed out': 'native_completion_timeout',
                    }
                    reason = reasons.get(str(error)) if type(error) is RuntimeError else None
                    if reason:
                        row = self.trajectory or {}
                        points = (row.get('payload') or {}).get('waypoints') or []
                        self.failure.update(reason=reason, accepted=row.get('accepted') is True,
                            progress=row.get('progress', 0), expected=len(points),
                            final_observation=bool(row.get('observation')))
                        if isinstance(row.get('error'), str):
                            self.failure['receipt_error'] = row['error']
                    if self.provider_failure is not None:
                        self.failure['provider'] = deepcopy(self.provider_failure)
                    if self.observation_status and self.observation_status['state'] == 'failed':
                        self.failure['observation'] = deepcopy(self.observation_status)
                    is_dream = self.model_id in (None, 'dream_one', 'dream_flash')
                    if is_dream and not reason and not self.provider_failure:
                        # Retain code locations, never exception messages, locals,
                        # absolute paths, images or provider response payloads.
                        trace, tb = [], error.__traceback__
                        while tb is not None:
                            module = tb.tb_frame.f_globals.get('__name__', '')
                            function = tb.tb_frame.f_code.co_name
                            if (isinstance(module, str) and module.startswith('remote_yam.')
                                    and all(part.isidentifier() for part in module.split('.'))
                                    and function.isidentifier()):
                                # Session API allows scalar list items at this depth.
                                trace.append(f'{module}.{function}:{tb.tb_lineno}'[:256])
                            tb = tb.tb_next
                        self.failure['trace'] = trace[-8:]
                        if self.state == 'predicting' and 'observation' not in self.failure:
                            self.failure['prediction_reason'] = prediction_reason(error, trace)
                    self.state = 'failed'
                # Native Stop is immediate even if the runner disconnects before
                # polling this failure. Its normal notification closes the lease.
                context = dict(zip(CONTEXT, self.context))
                try:
                    self._send(dict(schema_version=1, type='safety_abort', **context,
                        code='controller_executor_failed',
                        message=(prediction_message(self.failure) if is_dream else None)
                                or 'Controller Dream execution failed',
                        step_id=max(0, self.operator.api_last_step), observed_at=time.time(), details=self.failure))
                except Exception:
                    pass
                # Local cleanup must still run if notification delivery fails.
                self.operator.api_handle_stop(dict(context, reason='controller_executor_failed'))
        finally:
            with self.lock:
                if self.state not in TERMINAL:
                    self.state = 'cancelled'
            if native:
                native.close()
            with self.lock:
                self.native = None

    def _dispatch(self, payload):
        """Send a move; stop it at the last allowed position if the guard refuses it.

        The guard decides every time. A refused move has not started, so its step
        IDs are free. Each retry keeps a shorter start of the same move and holds
        its last position. A move with no allowed start is left to _wait_trajectory.
        """
        payload, reached = deepcopy(payload), []
        config = getattr(getattr(self.operator, '_safety_guardrails', None), '_config', None)
        if config is not None:
            payload['waypoints'], reached = limit_joints(payload['waypoints'],
                config.joint_lower_rad, config.joint_upper_rad)
        for retry in range(4):
            responses = self._send_packet(payload, reached)
            with self.lock:
                row = deepcopy(self.trajectory)
            result = row['result'] or {}
            waypoint = (result.get('details') or {}).get('waypoint')
            points = payload['waypoints']
            if (retry == 3 or self._cancelled() or result.get('status') != 'rejected'
                    or not path_limited(row) or type(waypoint) is not int
                    or not 0 < waypoint < len(points)):
                break
            held = {key: points[waypoint - 1][key] for key in POSITION_KEYS if key in points[waypoint - 1]}
            payload = dict(payload, trajectory_id='dream-' + uuid.uuid4().hex, dispatched_at=time.time(),
                waypoints=points[:waypoint] + [dict(point, **deepcopy(held)) for point in points[waypoint:]])
            reached = [*reached, f"{result['code']} after waypoint {waypoint}"]
        return responses

    def _limited(self, reason):
        with self.lock:
            self.limited_packets += 1
            self.last_limit = reason

    def _send_packet(self, payload, reached):
        with self.lock:
            self.trajectory = dict(payload=deepcopy(payload), accepted=False, progress=0,
                                   result=None, observation=None, adjustment=None, error=False,
                                   limits=list(reached))
            self.owned_receipts.append(tuple(payload[k] for k in CONTEXT) + (payload['trajectory_id'],))
        dispatch = (self.operator.api_handle_native_dream_trajectory
                    if getattr(self.operator, 'guarded_trajectories', False)
                    else self.operator.api_handle_joint_trajectory)
        responses = dispatch(payload)
        for response in responses or []:
            self.send(response)
        return responses

    def send(self, payload):
        """Consume only our native packet receipts, before their cloud transport."""
        with self.lock:
            row = self.trajectory
            same = row and all(payload.get(k) == row['payload'][k] for k in CONTEXT)
            kind = payload.get('type')
            if same and kind == 'observation':
                if payload.get('step_id') == row['payload']['waypoints'][-1]['step_id'] + 1:
                    played = row['accepted'] and row['progress'] == len(row['payload']['waypoints'])
                    if (not (played or workspace_held(row)) or payload.get('settled') is not True):
                        row['error'] = ('premature_final_observation' if not (played or workspace_held(row))
                                        else 'unsettled_final_observation')
                    row['observation'] = deepcopy(payload)
            if (same and kind in {'trajectory_progress', 'trajectory_result'}
                    and payload.get('trajectory_id') == row['payload']['trajectory_id']):
                points = row['payload']['waypoints']
                if kind == 'trajectory_progress':
                    i = row['progress']
                    if not row['accepted'] or i >= len(points) or payload.get('step_id') != points[i]['step_id']:
                        row['error'] = 'unexpected_progress'
                    else:
                        row['progress'] += 1
                elif payload.get('status') == 'accepted':
                    row['accepted'] = True
                    details = payload.get('details') or {}
                    if details.get('workspace_recovery') == 'adjusted':
                        if row['adjustment'] is not None and row['adjustment'] != details:
                            row['error'] = 'conflicting_workspace_adjustment'
                        row['adjustment'] = deepcopy(details)
                else:
                    if payload.get('status') == 'completed' and (
                            not row['accepted'] or row['progress'] != len(points) or not row['observation']):
                        row['error'] = 'incomplete_completion_receipt'
                    row['result'] = deepcopy(payload)
                return
            if kind in {'trajectory_progress', 'trajectory_result'} and (
                    tuple(payload.get(k) for k in CONTEXT) + (payload.get('trajectory_id'),)
                    in self.owned_receipts):
                return  # Late direct receipts never become unknown cloud packets.
        return self._send(payload)

    def _wait_trajectory(self, native):
        with self.lock:
            duration = len(self.trajectory['payload']['waypoints']) / 10
        deadline = time.monotonic() + duration + 60
        while not self._cancelled():
            with self.lock:
                row = deepcopy(self.trajectory)
            if row['error']:
                raise RuntimeError('Invalid native Dream receipt order')
            result = row['result']
            if result:
                points = row['payload']['waypoints']
                count, last = len(points), points[-1]['step_id']
                details = result.get('details') or {}
                if result.get('status') == 'completed':
                    obs = row['observation']
                    if (not row['accepted'] or row['progress'] != count or not obs
                            or obs.get('settled') is not True or result.get('step_id', last) != last):
                        raise RuntimeError('Incomplete native Dream execution evidence')
                    target = row['adjustment'] or points[-1]
                    if row['adjustment']:
                        if type(target.get('changed_waypoints')) is not int or not 1 <= target['changed_waypoints'] <= count:
                            raise RuntimeError('Invalid native workspace replacement')
                        native.trajectory_adjusted(target)
                    elif row['limits']:
                        # Replan from the position actually sent, not the refused one.
                        native.trajectory_adjusted({**{key: points[-1][key] for key in POSITION_KEYS},
                                                    'boundaries': row['limits']})
                    if row['limits']:
                        self._limited('; '.join(row['limits']))
                    mismatch = False
                    for side in ('left', 'right'):
                        key = side + '_joints_deg'
                        for values in (obs.get(key), target.get(key)):
                            if (not isinstance(values, list) or len(values) != 6
                                    or any(isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v) for v in values)):
                                raise RuntimeError('Missing finite native final joints')
                        mismatch |= any(abs(a-b) > math.degrees(.05) for a,b in zip(obs[key], target[key]))
                    if mismatch:
                        native.trajectory_failed('final_position_mismatch', 'Measured final target mismatch', count)
                    else:
                        native.trajectory_completed(obs, count)
                    return count
                code = result.get('code')
                held = workspace_held(row)
                settling = (code == 'joint_settle_timeout' and result.get('status') == 'aborted'
                    and row['accepted'] and row['progress'] == count and result.get('step_id') == last)
                if details.get('recoverable') is True and (held or settling):
                    native.trajectory_failed(code, 'Native controller held the packet', row['progress'], feedback=details)
                    self.cancelled.wait(.25)
                    return row['progress']
                if path_limited(row):
                    # No allowed start, or a check stopped it on the way. The arm
                    # holds its position and Dream plans again from there.
                    self._limited(code)
                    native.trajectory_failed(code, 'The controller cannot move further this way', row['progress'],
                                             feedback=dict(boundaries=[*row['limits'], code]))
                    self.cancelled.wait(.25)
                    return row['progress']
                raise RuntimeError('Native controller rejected Dream packet')
            if time.monotonic() > deadline:
                raise RuntimeError('Native Dream completion timed out')
            self.cancelled.wait(.02)


def install(hardware, **settings):
    """Compose after the station's existing calibration and recovery wrappers."""
    class DreamOperator(hardware.base.OperatorSimulator):
        def attach_api_client(self, client):
            # Native main constructs the operator first, attaches its client,
            # then starts HTTP/transport threads. Bind at that lifecycle hook.
            if hasattr(self, 'dream_executor'):
                if self.api_client is not client:
                    raise ValueError('Dream operator API client cannot be replaced')
                return
            super().attach_api_client(client)
            self.dream_executor = DreamControllerExecutor(self, **settings)

        def api_prepare_session(self, payload):
            observation = super().api_prepare_session(payload)
            if observation is not None:
                self.dream_executor.prepare(payload)
            return observation

        def api_handle_execution(self, payload):
            if payload.get('executor') == 'dream_one' or (settings.get('model_runtime') and payload.get('executor') == 'controller'):
                return self.dream_executor.request(payload)
            if self.dream_executor.context == tuple(getattr(self, 'api_' + k) for k in CONTEXT):
                raise ValueError('This lease belongs to Dream')
            handler = getattr(super(), 'api_handle_execution', None)
            if handler is None:
                raise ValueError('Unsupported executor')
            return handler(payload)

        def api_handle_stop(self, payload):
            executor = getattr(self, 'dream_executor', None)
            if executor and all(payload.get(k) == getattr(self, 'api_' + k) for k in ('session_id', 'lease_id')):
                executor.cancel()
            return super().api_handle_stop(payload)

        def api_connection_changed(self, connected, error=None):
            if not connected and hasattr(self, 'dream_executor'):
                self.dream_executor.cancel()
            return super().api_connection_changed(connected, error)

        def action(self, action, *args, **kwargs):
            if action == 'stop' and hasattr(self, 'dream_executor'):
                self.dream_executor.cancel()
            return super().action(action, *args, **kwargs)

        def status(self, *args, **kwargs):
            status = super().status(*args, **kwargs)
            if hasattr(self, 'dream_executor'):
                executor = self.dream_executor
                status['controller_executors'] = {'dream_one': executor.status()}
                if executor.model_runtime:
                    status['controller_executors']['controller'] = executor.status()
                    status['controller_models'] = executor.model_runtime.catalog
                    status['robot_id'] = executor.model_runtime.robot_id
            return status

        def stop(self):
            executor = getattr(self, 'dream_executor', None)
            if executor:
                executor.cancel()
            result = super().stop()
            if executor:
                executor.pool.close()
            return result

    hardware.PhysicalOperator = hardware.base.OperatorSimulator = DreamOperator
    return DreamOperator
