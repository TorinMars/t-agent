'use strict';
// `tcli engine ...`: the main engine runs a command or copies a file on a linked engine, like `ssh host cmd` and `scp`, through the relay
// /api/engine-exec (routes/engine-exec.js) of the T-Agent that started the terminal, which forwards it to the engine's /v1/exec and /v1/files. Wired into
// scripts/tcli.js with one GROUPS.engine line; it gets the shared helpers from there. See "tcli engine" in docs/design/tcli.md and "Running commands on
// linked engines" in docs/design/engine-exec.md. Node built-ins only.
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const https = require('node:https');
const os = require('node:os');

const TIME_LIMIT_EXIT = 124;
const SIGINT_EXIT = 130;
const HEAD_TIMEOUT_MS = 60_000;
const IDLE_MS = 120_000; // the engine sends a ping line every 20 s while a command is quiet

const HELP = `tcli engine: run a command or copy a file on a
linked engine (another computer linked to this
T-Agent), like ssh host cmd and scp. Only the
main engine can; every run is recorded on both
engines. For a shell to work in, use the page's
terminal on that engine.

Usage
  tcli engine list [--json]
  tcli engine exec <engine> [--cwd D] [--timeout S]
                   [--stdin] [--json] -- <command...>
  tcli engine put <engine> <local> <remote>
                   [--mode 644] [--mkdir] [--json]
  tcli engine get <engine> <remote> <local|->
                   [--force] [--json]
  tcli engine runs <engine> [--json]
  tcli engine stop <engine> <id>

<engine> is a name from tcli engine list (K01) or
its id. Remote paths are absolute or start with ~/
(the home folder of the user the terminals run as).

exec
  The command runs in that user's login shell. Its
  output arrives as it is written: stdout to your
  stdout, stderr to your stderr. tcli exits with the
  exit code of the command; the time limit is 124,
  Ctrl-C (it ends the command there) 130, a command
  killed by a signal 128 plus the signal number.
  --cwd D       the working folder there (default ~)
  --timeout S   seconds, default 120, at most 3600;
                at the limit the command and what it
                started get SIGTERM, then SIGKILL
  --stdin       send your stdin (text, up to 1 MiB)
  --json        print one JSON object at the end:
                { exit, signal, timed_out, ms,
                  stdout, stderr, truncated }
  Output beyond 8 MiB per stream is dropped (tcli says
  so); the command runs on to its end.
  Put the command after -- so its own options are not
  read by tcli. Several words are joined with spaces,
  as ssh does: quote what needs it.

put / get
  put sends a local file (up to 512 MiB) and writes
  it there as that user, through a temporary file and
  a rename, so a copy that stops leaves nothing.
  --mkdir makes the folders, --mode sets the mode
  (octal; an existing file keeps its own, a new one
  gets 644). A remote path ending in / gets the file
  name of the local file. get saves the file here
  (- writes it to stdout) and will not replace a file
  without --force.

runs / stop
  runs lists the commands and copies on that engine
  (the running ones and the last 50), without output;
  stop ends a running one by its id.

Examples
  tcli engine list
  tcli engine exec K01 -- uname -a
  tcli engine exec K01 --cwd ~/app --timeout 600 -- "npm test 2>&1 | tail -20"
  echo hi | tcli engine exec K01 --stdin -- cat
  tcli engine put K01 ./build.tgz ~/deploy/ --mkdir
  tcli engine get K01 ~/app/out.log ./out.log

Refusals (exit 2): this engine is not the main one,
that engine turned the permission off, or it does not
take this engine as its main. An engine that is too
old (exit 4) must be updated. Run only what the user
asked for; never print or copy secrets.

Exit codes of tcli itself
  1  wrong usage         2  refused
  3  not found           4  engine or network failed
  exec: the exit code of the command (see above)
`;

function createEngineGroup({ parseArgs, CliError, usage, EXIT, failureOf, networkFailure, humanSize }) {
  const request = (relay, method, route, { query, headers = {}, timeoutMs } = {}) => {
    const url = new URL(`/api/engine-exec${route}`, relay.origin);
    for (const [name, value] of Object.entries(query || {})) if (value !== undefined && value !== null) url.searchParams.set(name, String(value));
    const client = url.protocol === 'https:' ? https : http;
    return client.request(url, { method, headers: { ...relay.headers, ...headers }, ...(timeoutMs ? { timeout: timeoutMs } : {}) });
  };
  const readAll = response => new Promise((resolve, reject) => {
    const chunks = [];
    response.on('data', chunk => chunks.push(chunk));
    response.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    response.on('error', reject);
  });
  const parseJson = text => { try { return text ? JSON.parse(text) : null; } catch { return null; } };
  // A refusal as the error of this group; an engine that is too old says what to do.
  const refused = (status, body) => {
    const error = failureOf(status, body);
    if (body && body.error === 'ENGINE_EXEC_UNSUPPORTED') error.hint = 'update T-Agent on that engine, then try again';
    if (body && body.error === 'ENGINE_EXEC_DISABLED') error.hint = 'the user can turn it on in Settings on that engine ("Let the main engine run commands here")';
    if (body && body.error === 'ENGINE_EXEC_NOT_MAIN') error.hint = 'only the main engine manages the others; use a session there';
    return error;
  };

  function callJson(relay, method, route, { query, body, timeoutMs = 30_000 } = {}) {
    return new Promise((resolve, reject) => {
      const payload = body === undefined ? null : Buffer.from(JSON.stringify(body));
      const req = request(relay, method, route, { query, timeoutMs, headers: { Accept: 'application/json', ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': String(payload.length) } : {}) } });
      req.on('timeout', () => req.destroy(Object.assign(new Error('timed out'), { code: 'TIMEOUT' })));
      req.on('error', error => reject(networkFailure(error)));
      req.on('response', async response => {
        try {
          const answer = parseJson(await readAll(response));
          if (response.statusCode >= 200 && response.statusCode < 300) resolve(answer);
          else reject(refused(response.statusCode, answer));
        } catch (error) { reject(networkFailure(error)); }
      });
      req.end(payload || undefined);
    });
  }

  const SIGNALS = { SIGHUP: 1, SIGINT: 2, SIGQUIT: 3, SIGABRT: 6, SIGKILL: 9, SIGUSR1: 10, SIGSEGV: 11, SIGUSR2: 12, SIGPIPE: 13, SIGALRM: 14, SIGTERM: 15 };
  const exitOf = exit => {
    if (exit.timed_out) return TIME_LIMIT_EXIT;
    if (exit.error) return EXIT.server;
    if (Number.isInteger(exit.code)) return exit.code;
    if (exit.signal) return 128 + (SIGNALS[exit.signal] || os.constants.signals[exit.signal] || 0);
    return EXIT.server;
  };

  // ── list ──
  const stateOf = engine => (!engine.online ? 'offline'
    : engine.error === 'ENGINE_UNAUTHORIZED' ? 'the link is not accepted there any more'
      : engine.supported === false ? 'older T-Agent: update it'
        : engine.disabled ? 'switched off there'
          : engine.allowed === false ? 'does not take this engine as its main engine' : 'ready');
  function formatEngines(answer) {
    const engines = Array.isArray(answer && answer.engines) ? answer.engines : [];
    if (!engines.length) return 'No other computers are linked to this T-Agent.';
    const lines = [];
    for (const engine of engines) {
      lines.push(`${engine.name || engine.id}  (id ${engine.id})  ${stateOf(engine)}`);
      const details = [engine.platform, engine.shell ? `shell ${engine.shell}` : '', engine.home ? `home ${engine.home}` : ''].filter(Boolean).join(', ');
      if (details) lines.push(`  ${details}`);
    }
    return lines.join('\n');
  }
  async function list({ relay, flags, out }) {
    const answer = await callJson(relay, 'GET', '/engines');
    out(flags.json ? JSON.stringify(answer, null, 2) : formatEngines(answer));
    return EXIT.ok;
  }

  // ── exec ──
  async function readStdin(stdin) {
    if (!stdin || stdin.isTTY) throw usage('--stdin needs input: pipe the text in');
    const chunks = [];
    let size = 0;
    for await (const chunk of stdin) {
      size += chunk.length;
      if (size > 1024 * 1024) throw usage('--stdin takes at most 1 MiB; copy a bigger file with tcli engine put');
      chunks.push(chunk);
    }
    return Buffer.concat(chunks).toString('utf8');
  }

  async function exec({ relay, flags, positional, out, stdin, stdout, stderr }) {
    if (positional.length < 2) throw usage('Usage: tcli engine exec <engine> [--cwd D] [--timeout S] [--stdin] -- <command...>');
    const [engine, ...words] = positional;
    const command = words.join(' ');
    let timeout;
    if (flags.timeout !== undefined) {
      timeout = Number(flags.timeout);
      if (!Number.isFinite(timeout) || timeout <= 0) throw usage('--timeout is a number of seconds above 0');
    }
    const body = { command, ...(flags.cwd !== undefined ? { cwd: flags.cwd } : {}), ...(timeout !== undefined ? { timeout_s: timeout } : {}) };
    if (flags.stdin) body.stdin = await readStdin(stdin);
    const payload = Buffer.from(JSON.stringify(body));
    return new Promise((resolve, reject) => {
      const req = request(relay, 'POST', '/run', {
        query: { engine }, timeoutMs: HEAD_TIMEOUT_MS,
        headers: { Accept: 'application/x-ndjson', 'Content-Type': 'application/json', 'Content-Length': String(payload.length) },
      });
      let finished = false;
      const interrupt = () => { if (!finished) { finished = true; req.destroy(); resolve(SIGINT_EXIT); } };
      process.once('SIGINT', interrupt);
      const done = value => { process.removeListener('SIGINT', interrupt); if (!finished) { finished = true; resolve(value); } };
      const fail = error => { process.removeListener('SIGINT', interrupt); if (!finished) { finished = true; reject(error); } };
      req.on('timeout', () => req.destroy(Object.assign(new Error('timed out'), { code: 'TIMEOUT' })));
      req.on('error', error => fail(networkFailure(error)));
      req.on('response', async response => {
        if (response.statusCode !== 200) {
          try { fail(refused(response.statusCode, parseJson(await readAll(response)))); } catch (error) { fail(networkFailure(error)); }
          return;
        }
        req.setTimeout(IDLE_MS);
        let pending = '';
        let exit = null;
        const collected = { stdout: [], stderr: [] };
        const onEvent = event => {
          if (event.type === 'stdout' || event.type === 'stderr') {
            const data = Buffer.from(String(event.data || ''), event.encoding === 'base64' ? 'base64' : 'utf8');
            if (flags.json) collected[event.type].push(data);
            else (event.type === 'stdout' ? stdout : stderr).write(data);
          } else if (event.type === 'exit') exit = event;
        };
        response.setEncoding('utf8');
        response.on('data', chunk => {
          pending += chunk;
          let index;
          while ((index = pending.indexOf('\n')) >= 0) {
            const line = pending.slice(0, index);
            pending = pending.slice(index + 1);
            const event = parseJson(line);
            if (event && typeof event === 'object') onEvent(event);
          }
        });
        const ended = () => {
          if (pending.trim()) { const event = parseJson(pending); if (event) onEvent(event); }
          if (!exit) { fail(new CliError('The connection to the engine ended before the command did; it may still be running (tcli engine runs <engine>)', EXIT.server, { error: 'INCOMPLETE_RUN', message: 'The run did not report its end' })); return; }
          if (flags.json) {
            out(JSON.stringify({
              exit: exitOf(exit), code: exit.code, signal: exit.signal || null, timed_out: Boolean(exit.timed_out), stopped: Boolean(exit.stopped), ms: exit.ms, truncated: Boolean(exit.truncated),
              stdout: Buffer.concat(collected.stdout).toString('utf8'), stderr: Buffer.concat(collected.stderr).toString('utf8'), ...(exit.error ? { error: exit.error } : {}),
            }, null, 2));
          } else {
            if (exit.truncated) stderr.write('tcli: the output was longer than 8 MiB; the rest was dropped (the command ran to its end)\n');
            if (exit.timed_out) stderr.write(`tcli: the time limit was reached (${timeout || 120} s); the command was ended\n`);
            else if (exit.stopped) stderr.write('tcli: the command was stopped\n');
            else if (exit.error) stderr.write(`tcli: the command could not run (${exit.error})\n`);
          }
          done(exitOf(exit));
        };
        response.on('end', ended);
        response.on('aborted', () => { if (!exit) fail(networkFailure(Object.assign(new Error('aborted'), { code: 'ECONNRESET' }))); });
        response.on('error', error => fail(networkFailure(error)));
      });
      req.end(payload);
    });
  }

  // ── put / get ──
  const remoteArg = value => {
    if (typeof value !== 'string' || !value || value.includes('\0')) throw usage('A remote path is absolute or starts with ~/');
    if (value !== '~' && !value.startsWith('~/') && !value.startsWith('/')) throw usage(`The remote path "${value}" must be absolute or start with ~/`);
    return value;
  };

  async function put({ relay, flags, positional, out, stderr, cwd }) {
    if (positional.length !== 3) throw usage('Usage: tcli engine put <engine> <local> <remote> [--mode 644] [--mkdir]');
    const [engine, localArg, remoteGiven] = positional;
    const file = path.resolve(cwd, localArg);
    let stat;
    try { stat = fs.statSync(file); } catch { throw usage(`${file} does not exist`); }
    if (!stat.isFile()) throw usage(`${file} is not a file`);
    let remote = remoteArg(remoteGiven);
    if (remote.endsWith('/')) remote += path.basename(file);
    if (flags.mode !== undefined && !/^[0-7]{3,4}$/.test(flags.mode)) throw usage('--mode is three or four octal digits, such as 644');
    const answer = await new Promise((resolve, reject) => {
      const req = request(relay, 'PUT', '/files', {
        query: { engine, path: remote, size: stat.size, ...(flags.mode ? { mode: flags.mode } : {}), ...(flags.mkdir ? { mkdir: '1' } : {}) },
        headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': String(stat.size), Accept: 'application/json' },
      });
      // A refusal answers and closes while the body is still being sent: its answer wins over the broken pipe.
      let answered = false;
      req.on('error', error => setTimeout(() => { if (!answered) reject(networkFailure(error)); }, 300));
      req.on('response', async response => {
        answered = true;
        try {
          const body = parseJson(await readAll(response));
          if (response.statusCode >= 200 && response.statusCode < 300) resolve(body); else reject(refused(response.statusCode, body));
        } catch (error) { reject(networkFailure(error)); }
      });
      const source = fs.createReadStream(file);
      let sent = 0;
      let last = 0;
      source.on('data', chunk => {
        sent += chunk.length;
        if (stderr.isTTY && stat.size >= 8 * 1024 * 1024 && Date.now() - last > 1000) { last = Date.now(); stderr.write(`\rSending ${Math.floor((sent / stat.size) * 100)}% of ${humanSize(stat.size)}`); }
      });
      source.on('end', () => { if (last) stderr.write('\n'); });
      source.on('error', error => { req.destroy(); reject(new CliError(`Cannot read ${file}: ${error.message}`, EXIT.usage)); });
      source.pipe(req);
    });
    out(flags.json ? JSON.stringify(answer, null, 2) : `Copied ${file} (${humanSize(answer.bytes)}) to ${engine}:${answer.path}`);
    return EXIT.ok;
  }

  async function get({ relay, flags, positional, out, stdout, stderr, cwd }) {
    if (positional.length !== 3) throw usage('Usage: tcli engine get <engine> <remote> <local|-> [--force]');
    const [engine, remoteGiven, localArg] = positional;
    const remote = remoteArg(remoteGiven);
    const toStdout = localArg === '-';
    let file = null;
    if (!toStdout) {
      file = path.resolve(cwd, localArg);
      try { if (fs.statSync(file).isDirectory()) file = path.join(file, path.posix.basename(remote)); } catch { /* a new file */ }
      if (fs.existsSync(file) && !flags.force) throw usage(`${file} exists; add --force to overwrite it`);
    }
    const part = file ? `${file}.tcli-part-${process.pid}` : null;
    const result = await new Promise((resolve, reject) => {
      const req = request(relay, 'GET', '/files', { query: { engine, path: remote }, timeoutMs: 60_000, headers: { Accept: '*/*' } });
      req.on('timeout', () => req.destroy(Object.assign(new Error('timed out'), { code: 'TIMEOUT' })));
      req.on('error', error => reject(networkFailure(error)));
      req.on('response', async response => {
        if (response.statusCode !== 200) {
          try { reject(refused(response.statusCode, parseJson(await readAll(response)))); } catch (error) { reject(networkFailure(error)); }
          return;
        }
        req.setTimeout(0); // the answer started: a long download is not cut
        const expected = response.headers['content-length'] === undefined ? null : Number(response.headers['content-length']);
        let bytes = 0;
        let last = 0;
        const sink = file ? fs.createWriteStream(part, { mode: 0o644 }) : stdout;
        const fail = error => { if (part) fs.rm(part, { force: true }, () => {}); reject(error instanceof CliError ? error : networkFailure(error)); };
        response.on('data', chunk => {
          bytes += chunk.length;
          if (stderr.isTTY && expected && expected >= 8 * 1024 * 1024 && Date.now() - last > 1000) { last = Date.now(); stderr.write(`\rReceiving ${Math.floor((bytes / expected) * 100)}% of ${humanSize(expected)}`); }
        });
        response.on('aborted', () => fail(new CliError('The download was cut off', EXIT.server, { error: 'INCOMPLETE_DOWNLOAD', message: 'The download was cut off' })));
        response.on('error', fail);
        sink.on('error', fail);
        const finished = () => {
          if (last) stderr.write('\n');
          if (expected !== null && bytes !== expected) { fail(new CliError(`The download ended after ${bytes} of ${expected} bytes`, EXIT.server, { error: 'INCOMPLETE_DOWNLOAD', message: 'The download was cut off' })); return; }
          try { if (part) fs.renameSync(part, file); } catch (error) { fail(new CliError(`Cannot save ${file}: ${error.message}`, EXIT.usage)); return; }
          resolve({ engine, remote, file: file || '-', bytes });
        };
        if (file) { sink.on('finish', finished); response.pipe(sink); } else { response.on('end', finished); response.pipe(sink, { end: false }); }
      });
      req.end();
    });
    if (!toStdout) out(flags.json ? JSON.stringify(result, null, 2) : `Saved ${result.file} (${humanSize(result.bytes)}) from ${engine}:${remote}`);
    return EXIT.ok;
  }

  // ── runs / stop ──
  const seconds = ms => (ms === null || ms === undefined ? '' : `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)} s`);
  function formatRuns(answer) {
    const runs = Array.isArray(answer && answer.runs) ? answer.runs : [];
    if (!runs.length) return 'No runs yet.';
    return runs.map(run => {
      const what = run.kind === 'exec' ? run.command : `${run.kind === 'put' ? 'copy to' : 'copy from'} ${run.path}`;
      const how = run.status === 'running' ? 'running' : run.signal ? `signal ${run.signal}` : run.code !== null && run.code !== undefined ? `exit ${run.code}` : run.status;
      return `${run.id}  ${String(run.started_at || '').slice(0, 19).replace('T', ' ')}  ${how}${seconds(run.ms) ? `, ${seconds(run.ms)}` : ''}  ${what}${run.by ? `  (${run.by})` : ''}`;
    }).join('\n');
  }
  async function runs({ relay, flags, positional, out }) {
    if (positional.length !== 1) throw usage('Usage: tcli engine runs <engine>');
    const answer = await callJson(relay, 'GET', '/runs', { query: { engine: positional[0] } });
    out(flags.json ? JSON.stringify(answer, null, 2) : formatRuns(answer));
    return EXIT.ok;
  }
  async function stop({ relay, flags, positional, out }) {
    if (positional.length !== 2) throw usage('Usage: tcli engine stop <engine> <id>');
    const answer = await callJson(relay, 'POST', '/stop', { query: { engine: positional[0], id: positional[1] } });
    out(flags.json ? JSON.stringify(answer, null, 2) : `Stopping ${answer.run ? answer.run.id : positional[1]} on ${positional[0]}`);
    return EXIT.ok;
  }

  const COMMANDS = {
    list: { run: list },
    exec: { run: exec, values: ['cwd', 'timeout'], bools: ['stdin'] },
    put: { run: put, values: ['mode'], bools: ['mkdir'] },
    get: { run: get, bools: ['force'] },
    runs: { run: runs },
    stop: { run: stop },
  };
  return {
    help: HELP,
    async run(commandName, args, ctx) {
      const command = COMMANDS[commandName];
      if (!command) throw usage(`Unknown command "engine ${commandName}"; see tcli engine help`);
      const { flags, positional } = parseArgs(args, command);
      if (flags.help) { ctx.stdout.write(HELP); return EXIT.ok; }
      return command.run({ relay: ctx.relay(), flags, positional, out: ctx.out, stdin: ctx.stdin, stdout: ctx.stdout, stderr: ctx.stderr, cwd: ctx.cwd });
    },
  };
}

module.exports = { createEngineGroup, HELP };
