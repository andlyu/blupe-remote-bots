from pathlib import Path
from types import SimpleNamespace
from threading import Event
from unittest.mock import Mock

import pytest

from remote_yam.controller import RunnerController
from remote_yam import dream_policy
from remote_yam.dream_policy import DreamAdapter


MODEL = 'dreamlabs/dream-1-beta'


def adapter(*, warm=True):
    return DreamAdapter(provider='dream', model=MODEL, credentials='fixture', python='fixture',
                        directory=Path('fixture'), camera_source=Mock(), observation_source=Mock(),
                        robot_id='yam-1', warm_before_session=warm)


def test_warm_probe_respects_retry_after_and_discards_actions(monkeypatch):
    primary = adapter()
    workers = []
    result = {'ok': True, 'result': {'action': {'q_l_chunk': [[0.]*7 for _ in range(48)],
                                               'q_r_chunk': [[0.]*7 for _ in range(48)]}}}
    replies = iter([{'ok': False, 'reason': 'pool_warming', 'retry_after_s': 5},result])
    clock = SimpleNamespace(now=0.)
    monkeypatch.setattr(dream_policy, 'time', SimpleNamespace(monotonic=lambda: clock.now))
    def advance(interval):
        assert workers[-1].close_transport.called
        clock.now += interval
    monkeypatch.setattr(primary._stop, 'wait', advance)

    def ready(probe, cancelled):
        probe._worker = SimpleNamespace(call=Mock(return_value=next(replies)))
        probe.close_transport = Mock()
        workers.append(probe)
    monkeypatch.setattr(DreamAdapter, 'wait_ready', ready)
    monkeypatch.setattr(DreamAdapter, '_capture_tick', lambda probe: {'fixture': probe._prompt})
    primary.prepare_before_session('Stack two blocks')
    assert clock.now >= 5
    assert len(workers) == 2
    for probe in workers:
        probe.close_transport.assert_called_once()
        assert probe._worker.call.call_args.kwargs['ticks'] == [{'fixture': 'Hold the current pose.'}]
    assert primary._worker is None
    assert not primary._history
    assert 'task_progress' not in primary.public_config()


def test_ordinary_adapter_keeps_existing_admission_path():
    assert not hasattr(adapter(warm=False), 'prepare_before_session')


def test_provider_error_does_not_pass_readiness(monkeypatch):
    primary = adapter()
    closed = Mock()
    def ready(probe, cancelled):
        probe._worker = SimpleNamespace(call=Mock(return_value={'ok': False, 'reason': 'over_cap'}))
        probe.close_transport = closed
    monkeypatch.setattr(DreamAdapter, 'wait_ready', ready)
    monkeypatch.setattr(DreamAdapter, '_capture_tick', lambda probe: {'fixture': True})
    with pytest.raises(RuntimeError, match='over_cap'):
        primary.prepare_before_session('Stack blocks')
    closed.assert_called_once()
    assert 'task_progress' not in primary.public_config()


def controller_for_probe(monkeypatch, provider):
    api = SimpleNamespace(create_session=Mock(return_value={'session_id':'s-first','status':'queued'}),
                          open_events=Mock(return_value=Mock()), stop_session=Mock())
    controller = RunnerController(api, robot_id='yam-1', share_conversation=False)
    monkeypatch.setattr(controller, '_run_loop', lambda steps: None)
    return controller, api


def test_robot_session_is_created_only_after_the_probe_passes(monkeypatch):
    provider = adapter()
    can_pass = Event()
    provider.prepare_before_session = lambda prompt: can_pass.wait(2)
    controller, api = controller_for_probe(monkeypatch, provider)
    state = controller.join_and_run(provider, 'Stack blocks', run_duration_s=120)
    assert state['status'] == 'preparing'
    assert state['session_id'] is None
    assert state['run_started_at'] is None
    api.create_session.assert_not_called()
    can_pass.set()
    controller._worker.join(2)
    api.create_session.assert_called_once()
    assert controller.status()['status'] == 'queued'


def test_stop_during_warm_up_does_not_create_a_robot_session(monkeypatch):
    provider = adapter()
    can_pass = Event()
    provider.prepare_before_session = lambda prompt: can_pass.wait(2)
    controller, api = controller_for_probe(monkeypatch, provider)
    controller.join_and_run(provider,'Stack blocks')
    assert controller.stop()['status'] == 'stopped'
    can_pass.set()
    controller._worker.join(2)
    api.create_session.assert_not_called()


def test_stop_during_queue_handshake_releases_the_new_session(monkeypatch):
    provider = adapter()
    provider.prepare_before_session = lambda prompt: None
    controller, api = controller_for_probe(monkeypatch, provider)
    opening, finish = Event(), Event()
    def open_events(session_id):
        opening.set()
        assert finish.wait(2)
        return Mock()
    api.open_events.side_effect = open_events
    controller.join_and_run(provider, 'Stack blocks')
    assert opening.wait(2)
    assert controller.stop()['status'] == 'stopped'
    finish.set()
    controller._worker.join(2)
    api.stop_session.assert_called_once_with('s-first', reason='preparation_cancelled')
    assert controller.status()['status'] == 'stopped'


def test_parked_probe_supplies_neutral_grippers_without_mutating_station_feedback():
    primary = adapter()
    observation = {'mode': 'DISABLED', 'left_gripper': None, 'right_gripper': .8}
    primary.observation_source = lambda: {'observation': observation}
    assert primary._warmup_observation() == {'mode': 'DISABLED', 'left_gripper': .5, 'right_gripper': .8}
    assert observation['left_gripper'] is None
    observation['mode'] = 'API_ACTIVE'
    assert primary._warmup_observation() == {'observation': observation}


def test_local_worker_startup_is_cancellable_without_opening_a_probe(monkeypatch):
    primary = adapter()
    primary._admission_worker_ready = lambda: False
    monkeypatch.setattr(primary._stop, 'wait', lambda delay: primary._stop.set())
    ready = Mock()
    monkeypatch.setattr(DreamAdapter, 'wait_ready', ready)
    with pytest.raises(RuntimeError, match='cancelled'):
        primary.prepare_before_session('Stack blocks')
    ready.assert_not_called()
    assert 'task_progress' not in primary.public_config()


def test_hardware_yam1_accepts_run_preparation_while_local_worker_starts(tmp_path):
    import sys
    from playground import HostedRunner
    from remote_yam.session import MockSessionAPI

    credentials = tmp_path / 'credentials'
    credentials.write_text('DREAM_API_KEY=fixture\n')
    app = HostedRunner(public_origin='http://127.0.0.1:8799', development=True,
        session_api='http://127.0.0.1:8090', hardware_control=True, robot_id='yam-1',
        camera_origin='http://127.0.0.1:8089', api_factory=lambda: MockSessionAPI(auto_activate=False),
        dream_credentials_file=str(credentials), dream_python=sys.executable,
        dream_worker_ready=lambda: False)
    provider = app.extra_providers['dream'](MODEL, tmp_path / 'run')
    assert app.dream_providers['dream']['pre_admission_warmup'] is True
    assert callable(provider.prepare_before_session)
    assert provider._admission_worker_ready() is False
