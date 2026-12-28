// What both computers agree on when a session of one uses the T-Agent Browser of another ("Another computer's browser" in
// docs/design/browser-app-remote.md): the capability in /v1/info, the route, the methods that cross computers, and the messages. No dependencies.
const CAPABILITY = 'browser:remote';
const ROUTE = '/v1/browser-remote';
const MAX_ANSWER_BYTES = 48 * 1024 * 1024; // a screenshot of a whole page

// The methods a command of another computer may use. Left out: upload, downloads, recordings, tabs.reveal.
const REMOTE_METHODS = Object.freeze([
  'tabs.list', 'tabs.open', 'tabs.close', 'tabs.navigate', 'tabs.activate',
  'page.snapshot', 'page.query', 'page.eval', 'page.wait', 'page.screenshot', 'page.console', 'page.fetch', 'page.dialog',
  'input.click', 'input.type', 'input.press', 'input.hover', 'input.scroll', 'input.select', 'input.drag', 'input.fill', 'input.check', 'input.paste',
  'net.start', 'net.stop', 'net.list', 'net.get', 'debug.detach',
]);

// What a command cannot do across computers, as the words of the message; null when it can.
function unsupportedWord(method, params = {}) {
  if (method === 'input.upload') return 'Uploading files';
  if (typeof method === 'string' && method.startsWith('downloads.')) return 'Downloads';
  if (typeof method === 'string' && method.startsWith('record.')) return 'Recording';
  if (method === 'tabs.open' && params && (params.record !== undefined || params.window !== undefined)) return 'Recording (open --record)';
  return REMOTE_METHODS.includes(method) ? null : 'This command';
}

const unsupportedMessage = (word, computer) => `${word} is not available with another computer’s browser yet (T-Agent Browser on ${computer}). Nothing was sent. For this, use a browser of this computer with --browser.`;
const unreachableMessage = (computer, why) => `T-Agent Browser on ${computer} cannot be reached (${why}). Nothing was sent to another browser.`;
const olderMessage = computer => `${computer} runs an older version of T-Agent without the use of its browser from other computers: update T-Agent there. Nothing was sent to another browser.`;
const notAllowedMessage = computer => `${computer} does not let other computers use its browser. The person can turn it on there: Settings → Apps and plugins → Browser extension → Other computers. Nothing was sent to another browser.`;
const lostMessage = computer => `The connection to ${computer} dropped while the command ran. It may still have run there: look at the page before you repeat it.`;

module.exports = { CAPABILITY, ROUTE, MAX_ANSWER_BYTES, REMOTE_METHODS, unsupportedWord, unsupportedMessage, unreachableMessage, olderMessage, notAllowedMessage, lostMessage };
