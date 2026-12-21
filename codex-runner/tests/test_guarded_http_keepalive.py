import json
from types import SimpleNamespace
from unittest.mock import Mock

import pytest

from remote_yam.session import HttpSessionAPI, SessionAPIError


def response(payload, status=200):
    return SimpleNamespace(read=lambda: json.dumps(payload).encode(), status=status,
                           reason='OK' if status == 200 else 'Conflict', headers={}, will_close=False)


def client(monkeypatch, replies):
    monkeypatch.setenv('YAM_GUARDED_HTTP_KEEPALIVE', '1')
    monkeypatch.setattr('remote_yam.session.request.getproxies', lambda: {})
    connection = Mock(sock=Mock())
    connection.getresponse.side_effect = replies
    constructor = Mock(return_value=connection)
    monkeypatch.setattr('remote_yam.session.http.client.HTTPSConnection', constructor)
    api = HttpSessionAPI('https://session.invalid')
    api._session_capabilities['session'] = 'test-capability'
    return api, constructor, connection


def submit(api):
    return api.submit_trajectory('session', 'episode', 'lease', 'trajectory', 10,
        [{'step_id': 0, 'left_joints_deg': [0.] * 6, 'right_joints_deg': [0.] * 6,
          'left_gripper': .2, 'right_gripper': .2}], pose_binding_id='a' * 32, timeout_s=.8)


def test_guarded_session_capture_and_submit_reuse_one_tls_connection(monkeypatch):
    api, constructor, connection = client(monkeypatch, [response({'status':'running'}),
        response({'capture_id':'a'*32}), response({'accepted':True})])
    assert api.get_guarded_session('session')['status'] == 'running'
    assert api.capture_pose_binding('session','episode','lease',0,timeout_s=1.8)['capture_id'] == 'a'*32
    assert submit(api)['accepted']
    assert constructor.call_count == 1
    assert [call.args[:2] for call in connection.request.call_args_list] == [
        ('GET','/v1/sessions/session'), ('POST','/v1/sessions/session/pose-binding'),
        ('POST','/v1/sessions/session/trajectories')]
    assert connection.timeout == .8
    assert connection.request.call_args.kwargs['headers']['Authorization'] == 'Bearer test-capability'


def test_guarded_write_lost_response_is_not_replayed(monkeypatch):
    api, constructor, connection = client(monkeypatch, [response({'status':'running'}),
        ConnectionResetError('connection closed')])
    api.get_guarded_session('session')
    with pytest.raises(SessionAPIError, match='Server contact issue'):
        submit(api)
    assert constructor.call_count == 1 and connection.request.call_count == 2
    connection.close.assert_called_once()


def test_guarded_api_rejection_preserves_structured_error(monkeypatch):
    api, _, connection = client(monkeypatch, [response({'error':{'code':'invalid_session_state','message':'expired'}},409)])
    with pytest.raises(SessionAPIError, match='expired') as exc:
        submit(api)
    assert exc.value.code == 'invalid_session_state' and exc.value.status == 409
    assert connection.request.call_count == 1
