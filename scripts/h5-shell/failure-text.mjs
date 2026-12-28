// The sentence for a failed request of the page (`failure` in Form.jsx). The request helper puts the server's `error` into `error.message`, and
// that is sometimes a bare code (REMOTE_OFFLINE): a known code becomes a sentence the person can act on. An unknown code shows the server's own
// `message` when it sent one, else the code in a sentence. Anything that is not a bare code is shown after "Failed:". Pure, for test/h5-failure-text.test.js.
export const CODE_SENTENCES = Object.freeze({
  REMOTE_ALREADY_EXISTS: 'That device is linked already.',
  REMOTE_CANCELLED: 'The request was stopped. Try again.',
  REMOTE_CONNECTION_FAILED: 'Could not reach that device. Check that it is on and try again.',
  REMOTE_NOT_FOUND: 'That device is not linked any more. Open Settings again.',
  REMOTE_OFFLINE: 'That device is offline. Try again when it is back.',
  REMOTE_REQUEST_FAILED: 'That device could not do it. Try again.',
  REMOTE_RESPONSE_TOO_LARGE: 'That device sent an answer that is too large. Try again with less.',
  REMOTE_RESTORE_FAILED: 'Could not restore the link to that device. Link it again.',
  REMOTE_TIMEOUT: 'That device did not answer in time. Try again.',
  REMOTE_TUNNEL_BUSY: 'The link to that device is busy. Try again in a moment.',
  REMOTE_UNSUPPORTED: 'That is not available with another computer’s browser yet. Use a browser of this computer.',
  REMOTE_OLDER: 'That computer runs an older version. Update T-Agent and T-Agent Browser there.',
  REMOTE_UNREACHABLE: 'That computer’s browser cannot be reached. Check that the computer is on and linked.',
  REMOTE_LOST: 'The connection dropped while the command ran. It may still have run: check the page.',
  REMOTE_UNKNOWN_COMPUTER: 'The link does not say which computer it is. Unlink and link the two computers again.',
  REMOTE_NOT_ALLOWED: 'That computer does not let other computers use its browser. Turn it on there.',
  REMOTE_URL_MUST_NOT_HAVE_PATH: 'Enter the address of the device without a path.',
  ENGINE_OFFLINE: 'That device is offline. Try again when it is back.',
  ENGINE_UNAUTHORIZED: 'That device refused the link. Link it again.',
  MAIN_ENGINE_NOT_SET: 'No main engine is chosen. Choose one in Engines.',
  MAIN_ENGINE_NOT_LINKED: 'The main engine is not linked. Link it in Engines.',
  MAIN_ENGINE_UNSUPPORTED: 'The main engine runs an older version. Update it first.',
  PERSONAL_HOME_NOT_SET: 'No main engine is chosen. Choose one in Engines.',
  PERSONAL_HOME_NOT_LINKED: 'The main engine is not linked. Link it in Engines.',
  PERSONAL_HOME_UNSUPPORTED: 'The main engine runs an older version. Update it first.',
  DEVICE_NOT_LINKED: 'That device is not linked any more. Open Settings again.',
  DEVICE_SETTING_NOT_ALLOWED: 'This setting cannot be changed from here. Open that device’s own page.',
  DEVICE_SETTINGS_UNSUPPORTED: 'That device runs an older version. Update it first.',
  SETTINGS_UNAVAILABLE: 'The settings cannot be read right now. Try again.',
  LINK_JOIN_FAILED: 'Could not link the device. Try again.',
  AUTH_CODE_INVALID: 'The code is invalid or already used. Wait for the next code.',
  AUTH_RATE_LIMITED: 'Too many attempts. Try again in 15 minutes.',
  AGENT_CONFIG_FAILED: 'The setting could not be saved. Try again.',
  AGENT_CONFIG_UNSUPPORTED: 'This engine runs an older version that cannot keep this setting. Update it first.',
  AGENT_SKILL_FAILED: 'The skill could not be written. Try again.',
  AGENT_SKILL_UNKNOWN: 'This skill is not known on this device. Update T-Agent first.',
  RESTART_CONTINUE_FAILED: 'The session could not be continued. Try again.',
  SHARED_RULES_FAILED: 'The shared rules could not be saved. Try again.',
});

const BARE_CODE = /^(?=[0-9_]*[A-Z])[A-Z0-9_]+$/;

export function failureText(error, t = text => text) {
  const message = String((error && error.message) || '');
  if (BARE_CODE.test(message)) {
    if (Object.hasOwn(CODE_SENTENCES, message)) return t(CODE_SENTENCES[message]);
    const own = error.data && typeof error.data.message === 'string' ? error.data.message : '';
    if (own) return `${t('Failed')}: ${t(own)}`;
    return t('Something went wrong ({1}).').replace('{1}', message);
  }
  return `${t('Failed')}: ${message}`;
}
