import unittest
from unittest.mock import patch

from remote_yam import subscription_setup
from remote_yam.subscription_setup import launch_subscription, note_inference, probe_subscription, verify_subscription
from remote_yam.run_errors import public_run_error


class SubscriptionVerificationTests(unittest.TestCase):
    def test_probe_uses_selected_subscription_adapter_and_no_robot_input(self):
        for name, adapter_name, model in [('claude', 'ClaudeAdapter', 'claude-opus-5-5'),
                                          ('codex', 'CodexAdapter', 'gpt-6-astra')]:
            with self.subTest(provider=name), patch(f'remote_yam.{name}_policy.{adapter_name}') as cls:
                adapter = cls.return_value
                adapter.model = model
                adapter._post_json.return_value = {'output': [{'name': 'done'}]}
                self.assertEqual(probe_subscription(name, model), model)
                cls.assert_called_once_with(model, timeout_s=45)
                self.assertEqual(adapter._expected_camera_count, 0)
                payload = adapter._post_json.call_args.args[0]
                self.assertEqual(payload['tools'], [])
                self.assertEqual([item['type'] for item in payload['input'][0]['content']], ['input_text'])
                adapter._workspace.cleanup.assert_called_once()

    def test_probe_refuses_noncompletion_and_cleans_workspace_on_failure(self):
        with patch('remote_yam.claude_policy.ClaudeAdapter') as cls:
            adapter = cls.return_value
            adapter._post_json.return_value = {'output': [{'name': 'move_to'}]}
            with self.assertRaisesRegex(RuntimeError, 'required completion'):
                probe_subscription('claude')
            adapter._workspace.cleanup.assert_called_once()

    def test_saved_login_is_not_live_verification(self):
        with patch('remote_yam.claude_policy.claude_status', return_value={
                'ready': True, 'state': 'ready', 'message': 'Signed in'}), \
             patch('remote_yam.subscription_setup.probe_subscription') as probe:
            for error, state in [('Claude Code needs sign-in.', 'login_required'),
                                 ('Claude subscription usage limit reached.', 'usage_limit'),
                                 ('private service diagnostic', 'verification_failed')]:
                probe.side_effect = RuntimeError(error)
                result = verify_subscription('claude')
                self.assertFalse(result['ready'])
                self.assertFalse(result['verified'])
                self.assertEqual(result['state'], state)
                self.assertNotIn('private service diagnostic', result['message'])
            probe.side_effect = None
            probe.return_value = 'claude-opus-5-5'
            self.assertTrue(verify_subscription('claude')['verified'])

    def test_known_subscription_errors_have_explicit_public_labels(self):
        for error in ['Claude Code needs sign-in.', 'Codex needs ChatGPT sign-in.']:
            label = public_run_error({'error': 'RuntimeError: ' + error})
            self.assertIn('subscription sign-in', label)
            self.assertNotIn('API credentials', label)


class RunStartsAtOnceTests(unittest.TestCase):
    READY = {'ready': True, 'state': 'ready', 'message': 'Signed in'}

    def setUp(self):
        subscription_setup._known_failure.clear()
        self.addCleanup(subscription_setup._known_failure.clear)

    def test_astra_run_joins_without_a_test_request(self):
        with patch('remote_yam.codex_policy.codex_status', return_value=self.READY),              patch('remote_yam.subscription_setup.probe_subscription') as probe:
            self.assertTrue(launch_subscription('codex')['ready'])
            probe.assert_not_called()

    def test_signed_out_astra_is_still_refused(self):
        with patch('remote_yam.codex_policy.codex_status', return_value={
                'ready': False, 'state': 'login_required', 'message': 'Sign in'}):
            self.assertFalse(launch_subscription('codex')['ready'])

    def test_a_refused_subscription_is_checked_before_the_next_run(self):
        with patch('remote_yam.codex_policy.codex_status', return_value=self.READY),              patch('remote_yam.subscription_setup.probe_subscription') as probe:
            note_inference('codex', 'Codex subscription usage limit reached.')
            probe.side_effect = RuntimeError('usage limit')
            self.assertEqual(launch_subscription('codex')['state'], 'usage_limit')
            probe.side_effect, probe.return_value = None, 'gpt-6-astra'
            self.assertTrue(launch_subscription('codex')['verified'])
            launch_subscription('codex')
            self.assertEqual(probe.call_count, 2)

    def test_timeouts_do_not_hold_up_the_next_run(self):
        note_inference('codex', 'Codex inference timed out; no motion sent')
        self.assertNotIn('codex', subscription_setup._known_failure)

    def test_claude_still_verifies_first(self):
        with patch('remote_yam.claude_policy.claude_status', return_value=self.READY),              patch('remote_yam.subscription_setup.probe_subscription', return_value='m') as probe:
            launch_subscription('claude')
            probe.assert_called_once()
