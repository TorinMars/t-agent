// The file of a download ("Downloads" in docs/design/browser-downloads.md), checked by the relay before it is streamed to tcli. The browser and T-Agent
// are on one computer, so the file is already on this disk; the entry that names it comes from the extension and is not trusted: the path must be an
// absolute path to a regular file (symlinks resolved), of the size Chrome reported, within the limit, and not a credential (an SSH or cloud key, a
// .env file). The credential rules are those of services/browser-upload.js (kept in step by test/browser-downloads.test.js).
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { BridgeError } = require('./browser-bridge');

const MAX_DOWNLOAD_BYTES = 2 * 1024 * 1024 * 1024; // 2 GiB
const SECRET_DIRS = ['.ssh', '.aws', '.gnupg', '.kube', '.docker', path.join('.config', 'gh'), '.tagent'];
const SECRET_NAME = /^(\.env(\..*)?|id_(rsa|dsa|ecdsa|ed25519)(_sk)?|.*\.(pem|p12|pfx)|\.netrc|\.npmrc|\.pypirc|credentials(\.json)?)$/i;

// The entry must be complete and name a file; returns { file (the real path), size, filename }. Throws a BridgeError (the extension's codes
// DOWNLOAD_NOT_READY and DOWNLOAD_NOT_FOUND, BAD_PARAMS for a refused file) whose message never contains the path.
// `maxBytes` is a parameter for tests only.
function checkDownloadFile(entry, { home = os.homedir(), maxBytes = MAX_DOWNLOAD_BYTES } = {}) {
  if (!entry || typeof entry !== 'object') throw new BridgeError('DOWNLOAD_NOT_FOUND', 'No such download of this session', 404);
  if (entry.state !== 'complete') throw new BridgeError('DOWNLOAD_NOT_READY', 'The download is not complete (in progress, or it failed)', 409);
  const given = entry.path;
  if (typeof given !== 'string' || !path.isAbsolute(given) || given.includes('\u0000') || given.length > 4096) {
    throw new BridgeError('DOWNLOAD_NOT_FOUND', 'The browser did not report where the file was saved', 404);
  }
  let real;
  let stat;
  try {
    real = fs.realpathSync(given);
    stat = fs.statSync(real);
  } catch { throw new BridgeError('DOWNLOAD_NOT_FOUND', 'The downloaded file is no longer on this computer', 404); }
  if (!stat.isFile()) throw new BridgeError('DOWNLOAD_NOT_FOUND', 'The downloaded path is not a regular file', 404);
  if (Number.isFinite(entry.bytes_total) && entry.bytes_total >= 0 && stat.size !== entry.bytes_total) {
    throw new BridgeError('DOWNLOAD_NOT_READY', 'The file on disk is not the size the browser reported (still being written, or changed)', 409);
  }
  if (stat.size > maxBytes) throw new BridgeError('BAD_PARAMS', `The file is larger than ${Math.round(maxBytes / 1024 / 1024 / 1024)} GiB`, 413);
  const homeReal = (() => { try { return fs.realpathSync(home); } catch { return home; } })();
  const inside = path.relative(homeReal, real);
  const secretDir = !inside.startsWith('..') && !path.isAbsolute(inside) && SECRET_DIRS.some(dir => inside === dir || inside.startsWith(`${dir}${path.sep}`));
  if (secretDir || SECRET_NAME.test(path.basename(real)) || SECRET_NAME.test(path.basename(given))) {
    throw new BridgeError('BAD_PARAMS', 'The file looks like a credential; T-Agent does not hand it to an agent', 403);
  }
  const named = typeof entry.filename === 'string' ? entry.filename.split(/[\\/]/).pop() : '';
  return { file: real, size: stat.size, filename: (named || path.basename(real)).slice(0, 255) };
}

module.exports = { checkDownloadFile, MAX_DOWNLOAD_BYTES, SECRET_DIRS, SECRET_NAME };
