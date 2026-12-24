"""Public-safe descriptions of failures before a Dream trajectory is submitted."""

INPUTS = {
    'camera_top': 'the overhead camera frame',
    'camera_left': 'the left wrist camera frame',
    'camera_right': 'the right wrist camera frame',
    'camera_capture': 'a camera frame',
    'camera_roles': 'all three camera views',
    'observed_at': 'a fresh robot state timestamp',
    'observation_source': 'a reading from the robot',
    'left_joints_deg': 'left arm joint feedback',
    'right_joints_deg': 'right arm joint feedback',
    'left_gripper': 'left gripper feedback',
    'right_gripper': 'right gripper feedback',
    'jetson_id': 'the robot identity',
}

PREDICTION_REASONS = {
    'worker_timeout': 'The Dream worker timed out while waiting for a prediction.',
    'worker_failure': 'The Dream worker failed while requesting a prediction.',
    'worker_recovery': 'Dream could not recover its prediction worker.',
    'invalid_trajectory': 'Dream could not turn the predicted joint commands into a valid trajectory.',
    'lease_changed': 'The controller lost the run lease during prediction.',
    'identity_changed': 'The controller detected a change in robot identity.',
    'station_feedback': 'The controller could not read the robot state for Dream.',
    'prediction_failed': 'Dream stopped during prediction. The controller recorded no more specific cause.',
}


def prediction_message(details):
    """Only render known codes and bounded numbers, never raw exception or provider text."""
    if not isinstance(details, dict) or details.get('stage') != 'predicting':
        return None
    provider = details.get('provider')
    if isinstance(provider, dict):
        if provider.get('error_type') == 'DreamBadRequest' and provider.get('code') == 'DA-4000':
            return 'Dream rejected the prompt.'
        if provider.get('reason') == 'pool_full':
            return 'Dream had no available prediction workers.'
        if provider.get('error_type') in ('DreamTimeout', 'TimeoutError'):
            return 'The Dream service timed out during prediction.'
        status = provider.get('http_status')
        suffix = f' (HTTP {status})' if type(status) is int and 400 <= status <= 599 else ''
        return f'The Dream service failed to return a prediction{suffix}.'
    observation = details.get('observation')
    if isinstance(observation, dict) and observation.get('state') == 'failed':
        field = observation.get('field')
        item = INPUTS.get(field) if isinstance(field, str) else None
        status = observation.get('http_status')
        suffix = f' (HTTP {status})' if type(status) is int and 400 <= status <= 599 else ''
        return f'Dream could not get {item or "a valid robot observation"} for prediction{suffix}.'
    reason = details.get('prediction_reason')
    if isinstance(reason, str) and reason in PREDICTION_REASONS:
        return PREDICTION_REASONS[reason]
    return PREDICTION_REASONS['prediction_failed']
