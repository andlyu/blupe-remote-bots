from types import SimpleNamespace
from unittest.mock import Mock

import pytest

from remote_yam.controller import RunnerController
from remote_yam.session import HttpSessionAPI


@pytest.fixture
def dream_motion():
    feedback = dict(left_joints_deg=[0.] * 6, right_joints_deg=[0.] * 6,
                    left_gripper=.2, right_gripper=.2)
    lease = dict(session_id='session', episode_id='episode', lease_id='lease', robot_id='yam-1')
    api = Mock()
    api.get_session.return_value = dict(lease, status='running', latest_observation_step=0,
                                        guarded_generation=4)
    api.capture_pose_binding.return_value = dict(lease, **feedback, generation=4, step_id=0,
        status='captured', settled=True, capture_id='a' * 32, age_upper_bound_s=.1)
    runner = SimpleNamespace(_session_api=api, _robot_id='yam-1')
    provider = SimpleNamespace(provider_name='dream', planned_start_feedback=feedback)
    return runner, provider, api


def bind(runner, provider):
    return RunnerController._guarded_trajectory_binding(runner, provider, {'source': 'hardware'},
                                                    'session', 'episode', 'lease', 0)


@pytest.mark.parametrize("provider_name", ["dream", "dream_flash", "openai", "codex", "astra"])
def test_policy_binds_the_current_guarded_lease(dream_motion, provider_name):
    runner, provider, api = dream_motion
    provider.provider_name = provider_name
    assert bind(runner, provider)[:2] == ('a' * 32, 4)
    api.capture_pose_binding.assert_called_once_with('session', 'episode', 'lease', 0, timeout_s=1.8)


@pytest.mark.parametrize(('change', 'error'), [
    ({'generation': 5}, 'current guarded pose'),
    ({'left_joints_deg': [.5] * 6}, 'joint pose changed'),
])
def test_unrelated_or_changed_pose_cannot_bind(dream_motion, change, error):
    runner, provider, api = dream_motion
    api.capture_pose_binding.return_value.update(change)
    with pytest.raises(RuntimeError, match=error):
        bind(runner, provider)


def test_astra_without_planning_pose_cannot_dispatch(dream_motion):
    runner, provider, api = dream_motion
    provider.provider_name = 'openai'
    provider.planned_start_feedback = None
    with pytest.raises(RuntimeError, match='measured pose used for planning'):
        bind(runner, provider)
    api.capture_pose_binding.assert_not_called()


def test_unguarded_station_uses_the_existing_client_path(dream_motion):
    runner, provider, api = dream_motion
    runner._robot_id = 'another-station'
    assert bind(runner, provider) is None
    api.capture_pose_binding.assert_not_called()


def test_authenticated_trajectory_is_not_retried(dream_motion):
    _, _, api = dream_motion
    api.joint_counts = (6, 6)
    point = dict(step_id=0, left_joints_deg=[0.] * 6, right_joints_deg=[0.] * 6,
                 left_gripper=.2, right_gripper=.2)
    HttpSessionAPI.submit_trajectory(api, 'session', 'episode', 'lease', 'trajectory',
                                     10., [point], pose_binding_id='a' * 32, timeout_s=1.)
    api._request.assert_called_once()
    args, kwargs = api._request.call_args
    assert args[:2] == ('POST', '/v1/sessions/session/trajectories')
    assert args[2]['pose_binding_id'] == 'a' * 32
    assert kwargs['retry'] is False
