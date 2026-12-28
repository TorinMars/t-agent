'use strict';
// Says how far a long command is, to the T-Agent that runs the session ("Progress of a long command" in docs/design/claude-chat.md): used by
// `tcli progress` and by the test runner. It never throws and never fails its caller: outside a session, with an older server, or when the command
// is not a background command of Claude Code, it does nothing. Node built-ins only.
//
// Which background command it is: Claude Code writes the output of each into `.../tasks/<task id>.output`, and the shell it starts keeps that file
// as its standard output, also when the command itself sends its output elsewhere (`> log 2>&1`). So the nearest process up from this one that has such
// a file open as its output or error names the task. One thing more for dash (/bin/sh of Debian and Ubuntu): it redirects in the shell itself while a
// command runs, and keeps the original output on a higher descriptor (10 and up). So of a shell every descriptor counts, after its 1 and 2; of another
// program only 1 and 2, since Claude Code itself may hold the output files of other tasks open.
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const { execFileSync } = require('node:child_process');

const OUTPUT_FILE = /\/tasks\/([A-Za-z0-9_-]{4,64})\.output$/;
const SHELL = /^-?(ba|da|z|k|a)?sh$/;
const MAX_UP = 12;
const TIMEOUT_MS = 3000;

const run = (command, args) => {
  try { return execFileSync(command, args, { encoding: 'utf8', timeout: TIMEOUT_MS, stdio: ['ignore', 'pipe', 'ignore'] }); }
  catch (error) { return String((error && error.stdout) || ''); } // lsof ends with 1 when it could not look at one of the processes
};

// This process and the ones above it, the nearest first.
function ancestors(pid, { exec = run } = {}) {
  const parents = new Map();
  for (const line of exec('ps', ['-A', '-o', 'pid=,ppid=']).split('\n')) {
    const [child, parent] = line.trim().split(/\s+/).map(Number);
    if (child) parents.set(child, parent);
  }
  const chain = [];
  for (let at = pid; at > 1 && chain.length < MAX_UP && !chain.includes(at); at = parents.get(at)) chain.push(at);
  return chain;
}

// -> the task id, or null.
function taskIdOfProcess({ pid = process.pid, platform = process.platform, exec = run, readlink = fs.readlinkSync, readdir = fs.readdirSync, readFile = fs.readFileSync } = {}) {
  try {
    const chain = ancestors(pid, { exec });
    const open = new Map(); // pid -> { name, files: [[fd, path]] }
    const of = at => open.get(at) || open.set(at, { name: '', files: [] }).get(at);
    if (platform === 'linux') {
      for (const at of chain) {
        try { of(at).name = String(readFile(`/proc/${at}/comm`, 'utf8')).trim(); } catch { /* gone */ }
        let fds = ['1', '2'];
        try { if (SHELL.test(of(at).name)) fds = readdir(`/proc/${at}/fd`); } catch { /* not ours to see */ }
        for (const fd of fds) { try { of(at).files.push([Number(fd), readlink(`/proc/${at}/fd/${fd}`)]); } catch { /* closed, or not ours to see */ } }
      }
    } else {
      const lsof = fs.existsSync('/usr/sbin/lsof') ? '/usr/sbin/lsof' : 'lsof';
      let at = 0;
      let fd = 0;
      for (const line of exec(lsof, ['-a', '-p', chain.join(','), '-d', '1-255', '-F', 'pcfn']).split('\n')) {
        const value = line.slice(1);
        if (line[0] === 'p') at = Number(value);
        else if (line[0] === 'c') of(at).name = value;
        else if (line[0] === 'f') fd = Number(value);
        else if (line[0] === 'n') of(at).files.push([fd, value]);
      }
    }
    for (const at of chain) {
      const { name, files } = open.get(at) || { name: '', files: [] };
      const own = files.filter(([fd]) => fd === 1 || fd === 2);
      const saved = SHELL.test(name) ? files.filter(([fd]) => fd > 2).sort((x, y) => x[0] - y[0]) : [];
      for (const [, file] of [...own, ...saved]) {
        const found = OUTPUT_FILE.exec(file);
        if (found) return found[1];
      }
    }
  } catch { /* no id */ }
  return null;
}

// -> { url, headers } of the relay, or null outside a session, or when the environment switches it off (TA_PROGRESS=off, which the test runner gives its
// test processes so that a test never speaks for the run it is part of).
function endpointOf(env) {
  if (env.TA_PROGRESS === 'off' || !env.TA_HOOK_URL || !env.TA_HOOK_TOKEN) return null;
  try {
    const hook = new URL(env.TA_HOOK_URL);
    const task = hook.searchParams.get('task');
    const terminal = hook.searchParams.get('terminal');
    if (!['http:', 'https:'].includes(hook.protocol) || !task || !terminal) return null;
    return { url: new URL('/api/tcli/progress', hook.origin), headers: { 'X-T-Agent-Task': task, 'X-T-Agent-Terminal': terminal, 'X-T-Agent-Token': env.TA_HOOK_TOKEN } };
  } catch { return null; }
}

function post({ url, headers }, body, timeoutMs = TIMEOUT_MS) {
  return new Promise(resolve => {
    try {
      const data = Buffer.from(JSON.stringify(body));
      const request = (url.protocol === 'https:' ? https : http).request(url, { method: 'POST', agent: false, headers: { ...headers, 'Content-Type': 'application/json', 'Content-Length': data.length } }, response => {
        response.resume();
        response.on('end', () => resolve(response.statusCode === 200));
        response.on('error', () => resolve(false));
      });
      request.setTimeout(timeoutMs, () => request.destroy());
      request.on('error', () => resolve(false));
      request.on('close', () => resolve(false));
      request.end(data);
    } catch { resolve(false); }
  });
}

// For a command that reports many times: `report(progress)` sends at most every `everyMs` (the newest one wins), `flush(progress)` at once.
// Its timer never keeps the process alive.
function createReporter({ env = process.env, everyMs = 2000, taskId = taskIdOfProcess, send = post, now = Date.now } = {}) {
  const target = endpointOf(env);
  const id = target ? taskId() : null;
  let last = -Infinity;
  let timer = null;
  let next = null;
  const push = () => {
    clearTimeout(timer);
    timer = null;
    last = now();
    const body = next;
    next = null;
    return body ? send(target, { id, ...body }) : Promise.resolve(false);
  };
  return {
    active: Boolean(id),
    report(progress) {
      if (!id) return;
      next = progress;
      if (timer) return;
      const wait = last + everyMs - now();
      if (wait <= 0) { void push(); return; }
      timer = setTimeout(() => { void push(); }, wait);
      if (timer.unref) timer.unref();
    },
    flush(progress) {
      if (!id) return Promise.resolve(false);
      if (progress) next = progress;
      return push();
    },
  };
}

module.exports = { ancestors, taskIdOfProcess, endpointOf, post, createReporter };
