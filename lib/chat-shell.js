'use strict';
// The `!` commands of a chat session ("Shell commands" in docs/design/claude-chat-commands.md): T-Agent runs the command itself, with the environment, folder
// and user of the session's Claude process, and writes it and its output into the conversation the way Claude Code's terminal does (`<bash-input>`,
// `<bash-stdout>`, `<bash-stderr>`). No terminal and no input: a program that asks a question reads an empty input. Output is never logged.
const childProcess = require('child_process');
const fs = require('fs');

const TIMEOUT_MS = 10 * 60 * 1000;
const KILL_AFTER_MS = 3000;
const DRAIN_MS = 300;
const MAX_OUTPUT = 30000; // characters of each stream that are kept: the first and the last half
const MAX_COMMAND = 8000;
const TERMINAL_CODES = /\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)?|[@-Z\\-_])/g;

// Keeps the beginning and the end of a stream, bounded.
function collector(max) {
  const half = Math.floor(max / 2);
  let head = '';
  let tail = '';
  let dropped = 0;
  return {
    add(text) {
      const room = half - head.length;
      if (room > 0) { head += text.slice(0, room); text = text.slice(room); }
      if (!text) return;
      tail += text;
      if (tail.length > half) { dropped += tail.length - half; tail = tail.slice(-half); }
    },
    // Plain text: without terminal codes, a progress line as its last state.
    text() {
      const whole = dropped ? `${head}\n[... ${dropped} characters left out ...]\n${tail}` : head + tail;
      return whole.replace(TERMINAL_CODES, '').replace(/\r\n/g, '\n').replace(/[^\n]*\r(?!\n)/g, '').replace(/\n+$/, '');
    },
    truncated: () => dropped > 0,
  };
}

const shellOf = env => [env.SHELL, '/bin/zsh', '/bin/bash', '/bin/sh'].find(file => file && /\/(zsh|bash|sh)$/.test(file) && fs.existsSync(file)) || '/bin/sh';

// -> { done: Promise<{ code, stdout, stderr, stopped, timedOut, truncated, durationMs }>, stop() }. It never rejects.
function runShell({ command, cwd, env = process.env, runAs = null, timeoutMs = TIMEOUT_MS, maxOutput = MAX_OUTPUT, spawn = childProcess.spawn, now = Date.now }) {
  const startedAt = now();
  const out = collector(maxOutput);
  const err = collector(maxOutput);
  let child = null;
  let stopped = false;
  let timedOut = false;
  let killTimer = null;
  let timer = null;
  const signal = name => { try { process.kill(-child.pid, name); } catch { try { child.kill(name); } catch { /* gone */ } } };
  const end = () => {
    if (!child || killTimer) return;
    signal('SIGTERM');
    killTimer = setTimeout(() => signal('SIGKILL'), KILL_AFTER_MS);
  };
  const done = new Promise(resolve => {
    let finished = false;
    const finish = code => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      clearTimeout(killTimer);
      child?.stdout?.destroy();
      child?.stderr?.destroy();
      resolve({ code, stdout: out.text(), stderr: err.text(), stopped, timedOut, truncated: out.truncated() || err.truncated(), durationMs: now() - startedAt });
    };
    try {
      child = spawn(shellOf(env), ['-c', command], {
        cwd, env: { ...env, TERM: 'dumb', PAGER: 'cat', GIT_PAGER: 'cat', GIT_TERMINAL_PROMPT: '0' },
        ...(runAs ? { uid: runAs.uid, gid: runAs.gid } : {}), stdio: ['ignore', 'pipe', 'pipe'], detached: true,
      });
    } catch (error) {
      err.add(String(error.message));
      finish(127);
      return;
    }
    for (const [stream, into] of [[child.stdout, out], [child.stderr, err]]) {
      stream.setEncoding('utf8');
      stream.on('data', data => into.add(data));
    }
    timer = setTimeout(() => { timedOut = true; end(); }, timeoutMs);
    child.on('error', error => { err.add(String(error.message)); finish(127); });
    // A program the command left in the background may hold the pipes open: the command is over when its shell is.
    child.on('exit', (code, killedBy) => {
      const value = code === null ? (killedBy ? 128 + (require('os').constants.signals[killedBy] || 0) : 1) : code;
      const wait = setTimeout(() => finish(value), DRAIN_MS);
      child.on('close', () => { clearTimeout(wait); finish(value); });
    });
  });
  return { done, stop() { if (!child || child.exitCode !== null || child.signalCode !== null) return; stopped = true; end(); } };
}

// The output must not close its own tags.
const safe = text => text.replace(/<\/(bash-(?:stdout|stderr|input))>/g, '<\\/$1>');

// The two messages of the conversation for a command and what it answered, as Claude Code's terminal writes them. The end that was not a success is a
// line of its own in the error output, so the history can say it.
function messagesOf(command, result) {
  const end = result.stopped ? 'Command was stopped' : result.timedOut ? 'Command timed out' : result.code ? `Exit code ${result.code}` : '';
  const stderr = [result.stderr, end].filter(Boolean).join('\n');
  return [`<bash-input>${safe(command)}</bash-input>`, `<bash-stdout>${safe(result.stdout)}</bash-stdout><bash-stderr>${safe(stderr)}</bash-stderr>`];
}

module.exports = { runShell, messagesOf, MAX_COMMAND, MAX_OUTPUT, TIMEOUT_MS };
