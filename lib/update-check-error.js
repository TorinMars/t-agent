// What a failed update check reports ("A check that fails" in docs/design/update-check-and-versions.md).
//
// The check reads GitHub (a `git fetch`, or an HTTPS request for VERSION.json). When it fails, the status carries one of two short codes for the page:
//   UPDATE_CHECK_NETWORK  GitHub could not be reached: a time limit, DNS, a refused or dropped connection, a proxy or TLS problem.
//   UPDATE_CHECK_FAILED   anything else.
// A few codes that already have their own text for the person (a missing or untrusted version link, a malformed version file) keep their own code,
// because retrying does not help and the old text says more. The specific cause (`GIT_FETCH_FAILED`, `GITHUB_HTTP_404` ...) stays in `error_cause` of the
// status and in the service log; nothing here puts a URL or the output of a command into a message for the person.

const NETWORK = 'UPDATE_CHECK_NETWORK';
const FAILED = 'UPDATE_CHECK_FAILED';

// Failures where the check itself was understood and the cause is a setting or the content, not the network.
const OWN_CODES = new Set([
  'VERSION_URL_NOT_CONFIGURED', 'UNTRUSTED_VERSION_URL', 'INVALID_UPDATE_REPOSITORY', 'INVALID_UPDATE_REF',
  'VERSION_RESPONSE_TOO_LARGE', 'INVALID_APP_VERSION', 'INVALID_MANIFEST',
]);

// Error codes of Node's sockets and DNS.
const NETWORK_ERRNO = new Set([
  'ENOTFOUND', 'EAI_AGAIN', 'EAI_FAIL', 'ECONNREFUSED', 'ECONNRESET', 'ECONNABORTED', 'ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH', 'ENETDOWN',
  'EPIPE', 'EPROTO', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_SOCKET',
]);
// Our own codes that mean "no answer in time".
const NETWORK_CODES = new Set(['VERSION_REQUEST_TIMEOUT', 'UPDATE_CHECK_TIMEOUT', 'TOO_MANY_REDIRECTS']);
// What git (curl) says on stderr when the network is the reason. `details` of a failed command is already redacted and cut to its last 2000 characters.
const GIT_NETWORK = /could(?:n't| not) resolve (?:host|proxy)|failed to connect|connection (?:timed out|refused|reset)|timed out|timeout was reached|network is unreachable|no route to host|operation too slow|ssl[_ ]|\btls\b|proxy|early eof|remote end hung up|rpc failed|transfer closed|connection closed|gnutls|unexpected disconnect/i;
const HTTP_CLIENT_ERROR = /returned error:\s*4\d\d/i; // 401, 403, 404 ...: GitHub answered, so the network works
const KILLED_BY_LIMIT = /killed=true/; // execFile's own time limit ended the command
// What git says when the repository answers but is not readable from this computer (HTTPS or SSH).
const HTTP_ERROR = /returned error:\s*[45]\d\d/i;
const GIT_REFUSED = /repository (?:'[^']*' )?not found|authentication failed|could not read (?:username|password)|terminal prompts disabled|invalid username or (?:password|token)|permission denied \(publickey|could not read from remote repository|host key verification failed/i;

function classifyCheckError(error) {
  const code = String((error && error.message) || '');
  // What the main engine or the code it sent said (services/update-source.js) has its own text too.
  if (OWN_CODES.has(code) || code === 'BRANCH_DIVERGED' || /^UPDATE_MAIN_[A-Z_]+$/.test(code)) return { code, cause: code };
  const cause = /^[A-Z0-9_]+$/.test(code) ? code : FAILED;
  if (NETWORK_CODES.has(code) || code === NETWORK) return { code: NETWORK, cause };
  if (error && NETWORK_ERRNO.has(error.code)) return { code: NETWORK, cause: error.code };
  if (/^GITHUB_HTTP_\d+$/.test(code)) return { code: FAILED, cause };
  if (code === 'GIT_FETCH_FAILED') {
    const details = String((error && error.details) || '');
    if (HTTP_CLIENT_ERROR.test(details)) return { code: FAILED, cause };
    if (KILLED_BY_LIMIT.test(details) || GIT_NETWORK.test(details)) return { code: NETWORK, cause };
  }
  return { code: FAILED, cause };
}

// Whether a failed check means that GitHub could not be read from this computer: not reachable, or an answer that refuses (not found, not authorised, a
// server error). A failure of something else (the content read, a local Git problem) is not one. With Automatic, the main engine is asked then.
function githubUnreadable(error) {
  const { code, cause } = classifyCheckError(error);
  if (code === NETWORK || /^GITHUB_HTTP_\d+$/.test(cause)) return true;
  if (cause !== 'GIT_FETCH_FAILED') return false;
  const details = String((error && error.details) || '');
  return HTTP_ERROR.test(details) || GIT_REFUSED.test(details);
}

// A hard end for a step that may never answer (a child process that does not exit, a socket that stays open): the promise of `work` is raced against a
// timer, and the timer's error is UPDATE_CHECK_TIMEOUT (a network cause). `work` itself is not cancelled, but the check no longer waits for it.
function withDeadline(work, ms, { setTimeoutFn = setTimeout, clearTimeoutFn = clearTimeout } = {}) {
  let timer;
  const limit = new Promise((resolve, reject) => {
    timer = setTimeoutFn(() => reject(Object.assign(new Error('UPDATE_CHECK_TIMEOUT'), { details: `No answer within ${Math.round(ms / 1000)}s` })), ms);
  });
  const done = Promise.resolve(work);
  // The work may end after the deadline with an error nobody waits for any more.
  done.catch(() => {});
  return Promise.race([done, limit]).finally(() => clearTimeoutFn(timer));
}

module.exports = { NETWORK, FAILED, classifyCheckError, githubUnreadable, withDeadline };
