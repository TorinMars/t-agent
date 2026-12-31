// Runs git: always execFile with an argument array (never a shell), no prompts, a time limit and no locks for reads.
'use strict';
const childProcess = require('node:child_process');

const READ_TIMEOUT = 60000;
const NETWORK_TIMEOUT = 120000;
const WRITE_TIMEOUT = 300000;
const MAX_BUFFER = 128 * 1024 * 1024;
const BASE = ['--no-pager', '-c', 'core.quotepath=false', '-c', 'log.showSignature=false', '-c', 'color.ui=false'];

// Text from git that may be shown: a user name or token inside a URL is left out.
const clean = text => String(text || '').replace(/([a-z][a-z0-9+.-]*:\/\/)[^/\s@]+@/gi, '$1').trim();

class GitError extends Error {
  constructor(message, { code = null, stderr = '', stdout = '', timedOut = false } = {}) {
    super(message);
    this.name = 'GitError';
    Object.assign(this, { code, stderr, stdout, timedOut });
  }
}

const AUTH = /Authentication failed|could not read Username|could not read Password|terminal prompts disabled|Permission denied \(publickey|Host key verification failed/i;

function explain(error, stderr, stdout, timedOut) {
  if (error.code === 'ENOENT') return 'Git was not found. Install Git or set the "git.path" setting.';
  if (timedOut) return 'Git did not answer in time and was stopped.';
  if (AUTH.test(stderr)) return `Git could not sign in to the remote. Run the same command in a terminal once, then try again.\n${clean(stderr)}`;
  return clean(stderr) || clean(stdout) || `git ended with code ${error.code}`;
}

function createGit({ gitPath = 'git', env = process.env } = {}) {
  function run(cwd, args, { write = false, timeout } = {}) {
    const childEnv = {
      ...env, LC_ALL: 'C', LANG: 'C', GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: '', SSH_ASKPASS: '', SSH_ASKPASS_REQUIRE: 'never',
      GIT_EDITOR: 'true', GIT_MERGE_AUTOEDIT: 'no', GIT_PAGER: 'cat',
    };
    if (!write) childEnv.GIT_OPTIONAL_LOCKS = '0';
    const limit = timeout || (write ? WRITE_TIMEOUT : READ_TIMEOUT);
    return new Promise((resolve, reject) => {
      const child = childProcess.execFile(gitPath, [...BASE, ...args], { cwd, env: childEnv, timeout: limit, maxBuffer: MAX_BUFFER, encoding: 'utf8', windowsHide: true },
        (error, stdout, stderr) => {
          if (!error) { resolve(stdout); return; }
          const timedOut = Boolean(error.killed);
          reject(new GitError(explain(error, stderr, stdout, timedOut), { code: error.code, stderr, stdout, timedOut }));
        });
      if (child.stdin) child.stdin.end();
    });
  }
  return run;
}

module.exports = { createGit, GitError, clean, NETWORK_TIMEOUT };
