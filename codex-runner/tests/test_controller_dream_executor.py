import math
import threading
import time
from types import SimpleNamespace

import pytest

from remote_yam.controller_dream import NativeControllerDream
from remote_yam.controller_dream_executor import DreamControllerExecutor, install
from remote_yam.controller_executor import ROBOHOUSE


class Pool:
    def __init__(self, *args): pass
    def prime(self): pass
    def status(self): return {'ready': True}
    def factory(self, *args): raise AssertionError('No real SDK in unit tests')
    def close(self): pass


@pytest.mark.parametrize('registered', [False, True])
def test_executor_binds_native_guard_bounds_before_sdk_prime(registered):
    order = []
    class BoundPool(Pool):
        def configure_joint_bounds(self, lower, upper):
            order.append(('bounds', list(lower), list(upper)))
        def prime(self): order.append(('prime',))
    # Reuse the unit operator, with a fresh executor to verify startup ordering.
    op, old, *_ = setup()
    old.preparation_done.wait(1)
    op._safety_guardrails = SimpleNamespace(_config=SimpleNamespace(
        joint_lower_rad=[-2.] * 12, joint_upper_rad=[1.5] * 6 + [1.6] * 6))
    runtime = SimpleNamespace(dream_pool=BoundPool()) if registered else None
    if runtime:
        runtime.prime = runtime.dream_pool.prime
    ex = DreamControllerExecutor(op, robot_id=ROBOHOUSE, credentials='unused', python='unused',
        directory='unused', pool_factory=BoundPool, model_runtime=runtime)
    assert ex.preparation_done.wait(1)
    assert order == [('bounds', [-2.] * 12, [1.5] * 6 + [1.6] * 6), ('prime',)]


class Adapter:
    def __init__(self, **kwargs):
        self.kwargs = kwargs
        self.completed = self.failed = self.adjusted = 0
        self._max_commands = 1
    def configure_run_duration(self, seconds): pass
    def build_trajectory(self, prompt, obs, first):
        return [dict(step_id=first, left_joints_deg=[1.]*6, right_joints_deg=[2.]*6,
                     left_gripper=.3, right_gripper=.7)]
    def trajectory_completed(self, obs, count): self.completed += count
    def trajectory_failed(self, *args, **kwargs): self.failed += 1
    def trajectory_adjusted(self, details): self.adjusted += 1
    def close_transport(self): pass


def setup(native_handler=None, adapter_factory=Adapter):
    sent, submitted, adapters = [], [], []
    context = dict(session_id='session', episode_id='episode', lease_id='lease')
    def observation():
        return dict(context, type='observation', step_id=0, homed=True, settled=True,
                    observed_at=time.time(), left_joints_deg=[0.]*6, right_joints_deg=[0.]*6)
    op = SimpleNamespace(lock=threading.RLock(), api_session_id='session', api_episode_id='episode',
        api_lease_id='lease', api_authorized=True, mode='API_ACTIVE', api_last_step=-1,
        api_client=SimpleNamespace(jetson_id=ROBOHOUSE, send=sent.append),
        _api_observation_locked=observation)
    def stop(payload):
        op.api_authorized = False
        executor.cancel()
    op.api_handle_stop = stop
    def execute(payload):
        submitted.append(payload)
        if native_handler:
            return native_handler(op, payload)
        common = dict(context, trajectory_id=payload['trajectory_id'], reported_at=time.time())
        op.api_client.send(dict(common, type='trajectory_result', status='accepted'))
        for point in payload['waypoints']:
            op.api_client.send(dict(common, type='trajectory_progress', step_id=point['step_id'], executed_at=time.time()))
        final = dict(observation(), **{k:v for k,v in payload['waypoints'][-1].items() if k != 'step_id'})
        final['step_id'] = payload['waypoints'][-1]['step_id'] + 1
        op.api_client.send(final)
        op.api_last_step = final['step_id'] - 1
        # Installed native record leaves its optional result step_id absent;
        # exact progress and the settled next observation prove completion.
        op.api_client.send(dict(common, type='trajectory_result', status='completed'))
        return []
    op.api_handle_joint_trajectory = execute
    def native(*args, **kwargs):
        instance = NativeControllerDream(*args, **kwargs, adapter_factory=adapter_factory)
        adapters.append(instance.adapter)
        return instance
    executor = DreamControllerExecutor(op, robot_id=ROBOHOUSE, credentials='unused', python='unused',
        directory='unused', pool_factory=Pool, native_factory=native)
    executor.prepare(dict(context, task='move block', run_duration_s=120))
    request = dict(context, executor='dream_one', operation='start', payload={}, expires_at=time.time()+120)
    return op, executor, request, submitted, sent, adapters


def finish(executor):
    executor.thread.join(2)
    assert not executor.thread.is_alive()
    return executor.status()['state']


def test_full_native_loop_consumes_only_own_receipts_and_preserves_observations():
    op, executor, request, submitted, sent, adapters = setup()
    executor.request(request)
    assert finish(executor) == 'completed'
    assert len(submitted) == 1
    assert submitted[0]['lease_id'] == request['lease_id']
    assert [p['type'] for p in sent] == ['observation']
    assert adapters[0].completed == 1
    # New request ID for this lease cannot restart a completed policy.
    executor.request(request)
    assert len(submitted) == 1
    op.api_client.send(dict(type='trajectory_result', trajectory_id='other', **{
        k:request[k] for k in ('session_id', 'episode_id', 'lease_id')}))
    assert sent[-1]['trajectory_id'] == 'other'


def test_predict_operation_never_reaches_native_motion_handler():
    op, executor, request, submitted, sent, adapters = setup()
    executor.request(dict(request, operation='predict'))
    assert finish(executor) == 'completed'
    assert not submitted and not sent
    assert executor.status()['predictions'] == 1
    assert executor.status()['predicted_waypoints'] == 1
    assert executor.status()['packets'] == 0


@pytest.mark.parametrize('change', [dict(lease_id='wrong'), dict(expires_at=0),
    dict(payload={'prompt':'override'}), dict(operation='shell')])
def test_invalid_request_cannot_start_worker_or_motion(change):
    op, executor, request, submitted, sent, adapters = setup()
    with pytest.raises(ValueError): executor.request(dict(request, **change))
    assert not submitted and not adapters


def test_stop_returns_without_waiting_for_prediction_and_discards_late_packet():
    entered, release = threading.Event(), threading.Event()
    class Slow(Adapter):
        def build_trajectory(self, *args):
            entered.set()
            release.wait(2)
            return super().build_trajectory(*args)
    op, executor, request, submitted, sent, adapters = setup(adapter_factory=Slow)
    executor.request(request)
    assert entered.wait(1)
    executor.cancel()
    assert executor.thread.is_alive()  # Stop did not join the stalled prediction.
    op.api_authorized = False
    release.set()
    assert finish(executor) == 'cancelled'
    assert not submitted


def test_lease_change_discards_prediction_before_native_submission():
    class NewLease(Adapter):
        def build_trajectory(self, *args):
            op.api_lease_id = 'new-lease'
            return super().build_trajectory(*args)
    op, executor, request, submitted, sent, adapters = setup(adapter_factory=NewLease)
    executor.request(request)
    assert finish(executor) == 'cancelled'
    assert not submitted


def test_completed_without_all_progress_fails_closed_and_stops_native_lease():
    def incomplete(op, payload):
        return [dict(payload, type='trajectory_result', status='completed', step_id=0)]
    op, executor, request, submitted, sent, adapters = setup(native_handler=incomplete)
    executor.request(request)
    assert finish(executor) == 'failed'
    assert not op.api_authorized and adapters[0].completed == 0
    assert sent[-1]['type'] == 'safety_abort'
    assert sent[-1]['message'] == 'Controller Dream execution failed'


def test_explicit_wrong_completion_cursor_still_fails_after_all_progress():
    def wrong_cursor(op, payload):
        common = {k:payload[k] for k in ('session_id', 'episode_id', 'lease_id', 'trajectory_id')}
        op.api_client.send(dict(common, type='trajectory_result', status='accepted'))
        op.api_client.send(dict(common, type='trajectory_progress', step_id=0))
        op.api_client.send(dict(common, type='observation', step_id=1, settled=True,
            left_joints_deg=[1.]*6, right_joints_deg=[2.]*6))
        op.api_client.send(dict(common, type='trajectory_result', status='completed', step_id=99))
        return []
    op, executor, request, submitted, sent, adapters = setup(native_handler=wrong_cursor)
    executor.request(request)
    assert finish(executor) == 'failed'
    assert not op.api_authorized and adapters[0].completed == 0


def test_failed_notification_cannot_prevent_local_native_stop():
    def incomplete(op, payload):
        return [dict(payload, type='trajectory_result', status='completed', step_id=0)]
    op, executor, request, submitted, sent, adapters = setup(native_handler=incomplete)
    executor._send = lambda payload: (_ for _ in ()).throw(ConnectionError('private transport detail'))
    executor.request(request)
    assert finish(executor) == 'failed'
    assert not op.api_authorized


@pytest.mark.parametrize('code,expected', [('noncontiguous_step_id', 'noncontiguous_step_id'),
                                         ('private payload or credential', None)])
def test_native_rejection_retains_only_bounded_diagnostics(code, expected):
    def reject(op, payload):
        return [dict(payload, type='trajectory_result', status='rejected', code=code,
                     message='private native exception text')]
    op, executor, request, submitted, sent, adapters = setup(native_handler=reject)
    executor.request(request)
    assert finish(executor) == 'failed'
    failure = executor.status()['failure']
    assert failure == dict(stage='executing', error_type='RuntimeError',
                           native_status='rejected', native_code=expected,
                           reason='native_packet_rejected', accepted=False, progress=0,
                           expected=1, final_observation=False)
    assert sent[-1]['details'] == failure
    assert 'private' not in str(failure)
    assert not op.api_authorized


def test_provider_refusal_survives_native_stop_without_raw_error_or_payload():
    class Refused(Adapter):
        def build_trajectory(self, *args):
            self.interaction_sink('model_failure', 'private provider text',
                error_type='DreamServerError', code='DA-2000', reason='rate_limited',
                phase='predict', credentials='secret', payload={'private': 'image'})
            raise RuntimeError('private SDK exception')
    op, executor, request, submitted, sent, adapters = setup(adapter_factory=Refused)
    executor.request(request)
    assert finish(executor) == 'failed'
    failure = executor.status()['failure']
    assert failure['provider']['reason'] == 'rate_limited'
    assert failure['provider']['error_type'] == 'DreamServerError'
    assert 'private' not in str(failure) and 'secret' not in str(failure)
    assert sent[-1]['details'] == failure
    assert not op.api_authorized and not submitted


def test_premature_final_observation_is_not_accepted_after_later_progress():
    def out_of_order(op, payload):
        context = {k:payload[k] for k in ('session_id','episode_id','lease_id','trajectory_id')}
        op.api_client.send(dict(context, type='trajectory_result', status='accepted'))
        op.api_client.send(dict(context, type='observation', step_id=1, settled=True,
            left_joints_deg=[1.]*6, right_joints_deg=[2.]*6))
        op.api_client.send(dict(context, type='trajectory_progress', step_id=0))
        op.api_client.send(dict(context, type='trajectory_result', status='completed', step_id=0))
        return []
    op, executor, request, submitted, sent, adapters = setup(native_handler=out_of_order)
    executor.request(request)
    assert finish(executor) == 'failed'
    assert adapters[0].completed == 0


def test_native_workspace_hold_requires_evidence_and_fresh_prediction():
    def held(op, payload):
        op.api_last_step = payload['waypoints'][-1]['step_id']
        return [dict(payload, type='trajectory_result', status='rejected',
            code='left_tip_outside_workspace', details=dict(recoverable=True,
                workspace_recovery='held', hold='measured_position', next_step_id=1, executed_waypoints=0)),
            dict({k:payload[k] for k in ('session_id', 'episode_id', 'lease_id')},
                 type='observation', step_id=1, settled=True,
                 left_joints_deg=[0.]*6, right_joints_deg=[0.]*6)]
    op, executor, request, submitted, sent, adapters = setup(native_handler=held)
    executor.request(request)
    assert finish(executor) == 'completed'
    assert adapters[0].failed == 1 and adapters[0].completed == 0


@pytest.mark.parametrize('change', [dict(recoverable=False), dict(next_step_id=2),
                                  dict(executed_waypoints=1), dict(hold='unverified')])
def test_workspace_observation_cannot_excuse_unverified_hold(change):
    def held(op, payload):
        details = dict(recoverable=True, workspace_recovery='held', hold='measured_position',
                       next_step_id=1, executed_waypoints=0)
        details.update(change)
        return [dict(payload, type='trajectory_result', status='rejected',
                     code='left_tip_outside_workspace', details=details),
                dict({k:payload[k] for k in ('session_id', 'episode_id', 'lease_id')},
                     type='observation', step_id=1, settled=True)]
    op, executor, request, submitted, sent, adapters = setup(native_handler=held)
    executor.request(request)
    assert finish(executor) == 'failed'
    assert not op.api_authorized
    assert adapters[0].failed == adapters[0].completed == 0


def test_installed_operator_constructs_before_api_client_is_attached():
    class ExistingOperator:
        def __init__(self):
            self.api_client = None
        def attach_api_client(self, client):
            self.api_client = client
        def status(self, *, include_diagnostics=True):
            return {'mode':'DISABLED', 'diagnostics':include_diagnostics}
        def stop(self):
            return 'native stop'
    hardware = SimpleNamespace(base=SimpleNamespace(OperatorSimulator=ExistingOperator),
                               PhysicalOperator=ExistingOperator)
    installed = install(hardware, robot_id=ROBOHOUSE, credentials='unused', python='unused',
                        directory='unused', pool_factory=Pool)
    operator = installed()
    assert operator.api_client is None
    assert 'controller_executors' not in operator.status()
    assert operator.status(include_diagnostics=False)['diagnostics'] is False
    client = SimpleNamespace(jetson_id=ROBOHOUSE, send=lambda payload: None)
    operator.attach_api_client(client)
    assert operator.dream_executor.preparation_done.wait(1)
    executor = operator.dream_executor
    assert operator.status()['controller_executors']['dream_one']['worker']['ready']
    assert operator.status(include_diagnostics=False)['diagnostics'] is False
    operator.attach_api_client(client)
    assert operator.dream_executor is executor
    assert operator.stop() == 'native stop'


def test_native_completion_failure_retains_bounded_check_and_receipt_counts():
    def incomplete(op, payload):
        return [dict(payload, type='trajectory_result', status='completed', step_id=0)]
    op, executor, request, submitted, sent, adapters = setup(native_handler=incomplete)
    executor.request(request)
    assert finish(executor) == 'failed'
    failure = executor.status()['failure']
    assert failure['reason'] == 'invalid_receipt_order'
    assert failure['progress'] == 0 and failure['expected'] == 1
    assert failure['accepted'] is False and failure['final_observation'] is False
    assert sent[-1]['details'] == failure
    assert not op.api_authorized and adapters[0].completed == 0



def test_observation_failure_survives_stop_without_raw_payload_or_exception():
    class NoFrames(Adapter):
        def build_trajectory(self, *args):
            self.interaction_sink('observation_failure', 'private camera body',
                field='camera_right', cause='HTTPError', http_status=503,
                credentials='secret', payload={'private': 'image'})
            raise RuntimeError('private local error with secret')
    op, executor, request, submitted, sent, _ = setup(adapter_factory=NoFrames)
    executor.request(request)
    assert finish(executor) == 'failed'
    failure = executor.status()['failure']
    assert failure['observation'] == dict(state='failed', field='camera_right',
                                         http_status=503, cause='HTTPError')
    assert failure['trace'] and all(row.startswith('remote_yam.') for row in failure['trace'])
    assert sent[-1]['message'] == 'Dream could not get the right wrist camera frame for prediction (HTTP 503).'
    assert 'private' not in str(failure) and 'secret' not in str(failure)
    assert sent[-1]['details'] == failure
    assert not submitted and not op.api_authorized


def test_recovered_input_status_does_not_turn_success_into_failure():
    class Recovered(Adapter):
        def build_trajectory(self, *args):
            self.interaction_sink('observation_retry', 'private', field='camera_right', http_status=503)
            self.interaction_sink('observation_recovered', 'private')
            return super().build_trajectory(*args)
    _, executor, request, submitted, _, _ = setup(adapter_factory=Recovered)
    executor.request(request)
    assert finish(executor) == 'completed'
    assert len(submitted) == 1 and executor.status()['failure'] is None
    assert executor.status()['observation_status']['state'] == 'recovered'


def test_first_prediction_read_failure_explains_stop_without_leaking_exception():
    op, executor, request, submitted, sent, _ = setup()
    read_home = op._api_observation_locked
    def fail_read():
        raise RuntimeError('private state')
    def read_once():
        op._api_observation_locked = fail_read
        return read_home()
    op._api_observation_locked = read_once
    executor.request(request)
    assert finish(executor) == 'failed'
    assert not submitted and not op.api_authorized
    assert sent[-1]['details']['prediction_reason'] == 'station_feedback'
    assert 'could not read the robot state' in sent[-1]['message']
    assert 'private' not in str(sent[-1])


def test_unknown_prediction_failure_keeps_source_but_not_exception_text():
    class Broken(Adapter):
        def build_trajectory(self, *args):
            raise RuntimeError('secret payload')
    op, executor, request, submitted, sent, _ = setup(adapter_factory=Broken)
    executor.request(request)
    assert finish(executor) == 'failed'
    assert not submitted and not op.api_authorized
    assert sent[-1]['details']['prediction_reason'] == 'prediction_failed'
    assert 'secret' not in str(sent[-1])
    assert 'no more specific cause' in sent[-1]['message']


def test_second_prediction_does_not_report_the_previous_packet():
    from remote_yam.dream_policy import action_waypoints
    class BadChunk(Adapter):
        _max_commands = 2
        def configure_run_duration(self, seconds):
            self._max_commands = 2
        def build_trajectory(self, prompt, obs, first):
            if first:
                return action_waypoints({'q_l_chunk': [], 'q_r_chunk': []}, first)
            return super().build_trajectory(prompt, obs, first)
    op, executor, request, submitted, sent, _ = setup(adapter_factory=BadChunk)
    executor.request(request)
    assert finish(executor) == 'failed'
    assert len(submitted) == 1 and not op.api_authorized
    assert sent[-1]['details']['native_status'] is None
    assert sent[-1]['details']['prediction_reason'] == 'invalid_trajectory'


def test_observation_diagnostic_ignores_untrusted_fields_and_types():
    _, executor, _, _, _, _ = setup()
    executor._interaction('observation_failure', 'private', field=['private'], camera={},
                          cause={'private': 'data'}, http_status='private')
    assert executor.status()['observation_status'] == dict(state='failed', field='observation')


def test_exhausted_transient_camera_batch_is_not_yet_terminal():
    _, executor, _, _, _, _ = setup()
    executor._interaction('camera_failure', 'private', camera='right',
                          http_status=503, retryable=True)
    assert executor.status()['observation_status'] == dict(
        state='retrying', field='camera_right', http_status=503)


UPPER = 1.5076232672595429  # YAM-1 left joint 4


class LongMove(Adapter):
    """Three waypoints; the last two ask for left joint 4 past its upper limit."""
    targets = (80., 88., 95.)
    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.details, self.failures = [], []
    def build_trajectory(self, prompt, obs, first):
        return [dict(step_id=first + i, left_joints_deg=[1., 1., 1., value, 1., 1.],
                     right_joints_deg=[2.]*6, left_gripper=.1 * i, right_gripper=.7)
                for i, value in enumerate(self.targets)]
    def trajectory_adjusted(self, details):
        super().trajectory_adjusted(details)
        self.details.append(details)
    def trajectory_failed(self, *args, **kwargs):
        super().trajectory_failed(*args, **kwargs)
        self.failures.append((args, kwargs))


def limits(op):
    lower, upper = [-1.6]*12, [2.]*12
    upper[3] = UPPER
    op._safety_guardrails = SimpleNamespace(_config=SimpleNamespace(
        joint_lower_rad=lower, joint_upper_rad=upper))


def complete(op, payload):
    context = {k: payload[k] for k in ('session_id', 'episode_id', 'lease_id')}
    receipt = dict(context, trajectory_id=payload['trajectory_id'])
    op.api_client.send(dict(receipt, type='trajectory_result', status='accepted'))
    for point in payload['waypoints']:
        op.api_client.send(dict(receipt, type='trajectory_progress', step_id=point['step_id']))
    last = payload['waypoints'][-1]
    op.api_client.send(dict(context, type='observation', step_id=last['step_id'] + 1, settled=True,
        left_joints_deg=last['left_joints_deg'], right_joints_deg=last['right_joints_deg']))
    op.api_last_step = last['step_id']
    op.api_client.send(dict(receipt, type='trajectory_result', status='completed'))
    return []


def refuse(payload, code, waypoint):
    return [dict(payload, type='trajectory_result', status='rejected', code=code,
                 details=dict(waypoint=waypoint))]


def test_joint_past_its_limit_stops_at_the_limit_and_the_run_goes_on():
    op, executor, request, submitted, sent, adapters = setup(complete, LongMove)
    limits(op)
    executor.request(request)
    assert finish(executor) == 'completed', executor.status()['failure']
    held = math.degrees(UPPER - .02)
    points = submitted[0]['waypoints']
    assert [p['left_joints_deg'][3] for p in points] == pytest.approx([80., held, held])
    # Every other joint, both grippers and the step IDs are as Dream asked.
    assert [p['left_gripper'] for p in points] == [0., .1, .2]
    assert all(p['left_joints_deg'][:3] == [1.]*3 and p['right_joints_deg'] == [2.]*6 for p in points)
    # Dream continues from the position that was sent, not from the refused one.
    assert adapters[0].details[0]['left_joints_deg'][3] == pytest.approx(held)
    assert 'left joint 4 upper limit' in adapters[0].details[0]['boundaries'][0]
    assert executor.status()['limited_packets'] == 1 and op.api_authorized


def test_moves_inside_the_limits_are_sent_unchanged():
    class Inside(LongMove):
        targets = (80., 85., math.degrees(UPPER))
    op, executor, request, submitted, sent, adapters = setup(complete, Inside)
    limits(op)
    executor.request(request)
    assert finish(executor) == 'completed'
    assert [p['left_joints_deg'][3] for p in submitted[0]['waypoints']] == list(Inside.targets)
    assert not adapters[0].details and executor.status()['limited_packets'] == 0


def test_predicted_collision_holds_the_last_allowed_position():
    def collide(op, payload):
        return refuse(payload, 'predicted_collision', 2) if len(submitted) == 1 else complete(op, payload)
    op, executor, request, submitted, sent, adapters = setup(collide, LongMove)
    executor.request(request)
    assert finish(executor) == 'completed', executor.status()['failure']
    first, second = submitted
    assert first['trajectory_id'] != second['trajectory_id']
    assert second['waypoints'][:2] == first['waypoints'][:2]
    assert second['waypoints'][2] == dict(first['waypoints'][1], step_id=2)
    assert adapters[0].details[0]['left_joints_deg'][3] == 88.
    assert op.api_authorized and not [p for p in sent if p['type'] == 'safety_abort']


def test_move_with_no_allowed_start_sends_nothing_and_dream_plans_again():
    def collide(op, payload):
        return refuse(payload, 'predicted_collision', 0) if len(submitted) == 1 else complete(op, payload)
    class Twice(LongMove):
        calls = 0
        def build_trajectory(self, *args):
            type(self).calls += 1
            return super().build_trajectory(*args)
    op, executor, request, submitted, sent, adapters = setup(collide, Twice)
    executor.request(request)
    assert finish(executor) == 'completed', executor.status()['failure']
    assert Twice.calls == 2
    assert adapters[0].failures[0][0][0] == 'predicted_collision'
    assert submitted[1]['waypoints'][0]['step_id'] == 0  # Refused step IDs stay free.


def test_check_that_stops_a_move_on_the_way_keeps_the_run():
    def stopped(op, payload):
        receipt = {k: payload[k] for k in ('session_id', 'episode_id', 'lease_id', 'trajectory_id')}
        op.api_client.send(dict(receipt, type='trajectory_result', status='accepted'))
        op.api_client.send(dict(receipt, type='trajectory_progress', step_id=0))
        op.api_last_step = 2
        op.api_client.send(dict(receipt, type='trajectory_result', status='aborted', step_id=1,
                                code='predicted_collision', details=dict(waypoint=1)))
        return []
    op, executor, request, submitted, sent, adapters = setup(stopped, LongMove)
    executor.request(request)
    assert finish(executor) == 'completed', executor.status()['failure']
    assert adapters[0].failures[0][0][2] == 1 and executor.status()['waypoints'] == 1


@pytest.mark.parametrize('code', ['collision_checker_failed', 'safety_guardrails_unavailable',
    'physical_execution_failure', 'start_joint_3_outside_limits', 'operator_not_authorized', 'lease_mismatch'])
def test_other_refusals_still_end_the_run(code):
    op, executor, request, submitted, sent, adapters = setup(
        lambda op, payload: refuse(payload, code, 1), LongMove)
    executor.request(request)
    assert finish(executor) == 'failed'
    assert len(submitted) == 1 and not op.api_authorized


def test_stop_during_a_refusal_sends_no_shorter_move():
    def stopped(op, payload):
        executor.cancel()
        return refuse(payload, 'predicted_collision', 2)
    op, executor, request, submitted, sent, adapters = setup(stopped, LongMove)
    executor.request(request)
    assert finish(executor) == 'cancelled'
    assert len(submitted) == 1
