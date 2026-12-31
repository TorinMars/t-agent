// Parsers of git's machine output. Fields are separated by NUL, so names with spaces, tabs or non-ASCII letters stay whole.
'use strict';

const REF_FORMAT = ['refname', 'objectname', '*objectname', 'upstream', 'upstream:remotename', 'upstream:remoteref', 'upstream:track,nobracket', 'symref']
  .map(name => `%(${name})`).join('%00');

// `git for-each-ref --format=REF_FORMAT`: one ref a line (a ref name cannot hold a new line).
function parseRefs(text, remotes) {
  const local = [];
  const remote = [];
  const tags = [];
  for (const line of text.split('\n')) {
    if (!line) continue;
    const [full, object, peeled, upstream, upstreamRemote, upstreamRef, track, symref] = line.split('\0');
    if (symref) continue; // origin/HEAD
    const hash = peeled || object;
    if (full.startsWith('refs/heads/')) {
      const ahead = /ahead (\d+)/.exec(track || '');
      const behind = /behind (\d+)/.exec(track || '');
      local.push({
        ref: full, name: full.slice(11), hash, upstream: upstream || '', upstreamRemote: upstreamRemote || '', upstreamRef: upstreamRef || '',
        gone: track === 'gone', ahead: ahead ? Number(ahead[1]) : 0, behind: behind ? Number(behind[1]) : 0,
      });
    } else if (full.startsWith('refs/remotes/')) {
      const short = full.slice(13);
      // The longest remote name that leads the ref (a remote may be called `a/b`).
      const owner = remotes.filter(name => short.startsWith(`${name}/`)).sort((a, b) => b.length - a.length)[0] || short.split('/')[0];
      remote.push({ ref: full, name: short, remote: owner, branch: short.slice(owner.length + 1), hash });
    } else if (full.startsWith('refs/tags/')) {
      tags.push({ ref: full, name: full.slice(10), hash });
    }
  }
  return { local, remote, tags };
}

const LOG_FORMAT = '%H%x00%P%x00%aN%x00%aE%x00%at%x00%s';
const LOG_FIELDS = 6;

// `git log -z --format=LOG_FORMAT`.
function parseLog(text) {
  const parts = text.split('\0');
  const commits = [];
  for (let i = 0; i + LOG_FIELDS <= parts.length; i += LOG_FIELDS) {
    const [hash, parents, author, email, time, subject] = parts.slice(i, i + LOG_FIELDS);
    commits.push({ hash: hash.trim(), parents: parents ? parents.split(' ') : [], author, email, time: Number(time), subject });
  }
  return commits;
}

// `--name-status -z` of diff and diff-tree: status, path and, for a rename or copy, the new path.
function parseNameStatus(text) {
  const parts = text.split('\0');
  const files = [];
  for (let i = 0; i < parts.length - 1;) {
    const code = parts[i];
    if (!code) { i += 1; continue; }
    const status = code[0];
    if (status === 'R' || status === 'C') {
      files.push({ status, oldPath: parts[i + 1], path: parts[i + 2] });
      i += 3;
    } else {
      files.push({ status, oldPath: parts[i + 1], path: parts[i + 1] });
      i += 2;
    }
  }
  return files;
}

const zList = text => text.split('\0').filter(Boolean);

module.exports = { REF_FORMAT, parseRefs, LOG_FORMAT, parseLog, parseNameStatus, zList };
