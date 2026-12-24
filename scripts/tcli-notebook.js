'use strict';
// `tcli notebook ...`: an agent session makes, reads, edits and runs the Shell notebooks of its task, through the relay /api/tcli/notebooks
// (routes/tcli-notebook.js), which is the page's own notebook API behind the terminal credential. Wired into scripts/tcli.js with one GROUPS.notebook
// line; it gets the shared helpers from there. See "tcli notebook" in docs/design/shell-notebook.md. Node built-ins only.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const SOURCE_MAX = 1024 * 1024;
const INPUT_MAX = 64 * 1024;
const LINES_DEFAULT = 40;
const TIMEOUT_DEFAULT = 120;
const TIMEOUT_MAX = 3600;
const STREAM_START_MS = 30_000;

const HELP = `tcli notebook: Shell notebooks of a task

A notebook is cells of shell commands (code) and
Markdown text, run in one long-lived shell, shown
live on the T-Agent page. The file is .ipynb.

Usage
  tcli notebook list [--files]
  tcli notebook new [title] [--file <f.ipynb>]
  tcli notebook show <nb> [--outputs]
        [--lines N] [--cell <cell>]
  tcli notebook cell add <nb> [--markdown]
        [--at N|--after <cell>|--before <cell>]
        [--source T | --file F]   (else stdin)
  tcli notebook cell set <nb> <cell>
        [--source T | --file F]   (else stdin)
  tcli notebook cell type <nb> <cell>
        code|markdown
  tcli notebook cell move <nb> <cell>
        --to N | --after <cell> | --before <cell>
  tcli notebook cell rm <nb> <cell>... --yes
  tcli notebook run <nb> <cell>...|--all
        [--wait] [--timeout S] [--lines N]
  tcli notebook input <nb> <text>
  tcli notebook interrupt <nb>
  tcli notebook restart <nb>
  tcli notebook stop <nb>
  tcli notebook clear <nb> [<cell>...]
  tcli notebook rename <nb> <title>
  tcli notebook rm <nb> --yes

Every command takes --json and --task <id|title>
(default: this terminal's task). This computer's
tasks only.

Names
  <nb>    its id, its exact title (any case) or
          its file path (notebooks/x.ipynb)
  <cell>  its id (show prints it; prefer it) or
          '#2', its place now. Quote '#2': a
          bare #2 is a shell comment.
  --rev R with a command that names cells: fail
          when the notebook's revision is not R
          (use it with '#N').

Running
  run queues code cells; --wait follows them,
  prints each exit code, time and last lines,
  and exits 0 only when all ended with exit 0.
  A failing cell drops the cells after it.
  After --timeout (default ${TIMEOUT_DEFAULT} s) it exits 1
  with "still running"; the cell goes on: look
  with show --outputs, end with interrupt.
  Without --wait it returns at once.
  restart and stop lose the shell's state.
  input sends the text and Enter (--enter is
  accepted; Enter is always sent).
  From a cell of the same notebook --wait is
  refused: it would wait for itself.

Example
  tcli notebook new "Release check"
  tcli notebook cell add "Release check" \\
    --source 'cd /tmp; NAME=world'
  echo 'echo hello $NAME' |
    tcli notebook cell add "Release check"
  tcli notebook run "Release check" --all --wait
  tcli notebook show "Release check" --outputs

Rules
  Ask the user before cell rm and rm (--yes is
  for after their yes), and before cell set or
  clear on a cell the user wrote or whose output
  matters. Put no secrets into cells.
  rm ends the shell and removes the session; the
  .ipynb file is kept.

Limits
  One shell per notebook: cells share its state.
  Output is text (the last 10000 lines, 2 MB).
  At most 200 changes per command and 1 MB per
  cell source. No program that takes the whole
  screen (vim, less). An archived or moving task
  takes no changes.

Exit codes
  0  done
  1  wrong usage, a refusal, or a cell failed or
     is still running
  2  not in a T-Agent terminal, or refused
  3  no such task, notebook or cell
  4  T-Agent cannot be reached
`;

// The notebook API answers with a code only ("HTTP API" in docs/design/shell-notebook.md): the sentences of the command.
const SENTENCES = {
  TASK_NOT_FOUND: 'There is no such task; see tcli task list',
  TASK_ARCHIVED: 'The task is archived: restore it first',
  TASK_MOVING: 'The task is moving to another machine: try again later',
  TASK_HAS_NO_FOLDER: 'This task has no folder, so it cannot hold a notebook',
  NOTEBOOK_NOT_FOUND: 'There is no such notebook',
  CELL_NOT_FOUND: 'There is no such cell in the notebook',
  INVALID_NOTEBOOK_OPS: 'The change is refused (at most 200 changes and 1 MB per cell source)',
  INVALID_NOTEBOOK_PATH: 'The file must be an existing .ipynb file inside the task folder, named by its relative path',
  INVALID_NOTEBOOK_INPUT: 'The input is refused (at most 64 KB of text)',
  NOTEBOOK_TOO_LARGE: 'The notebook file is larger than 20 MB',
  NOTEBOOK_FILE_UNREADABLE: 'The notebook file cannot be read (it is not a Jupyter notebook, nbformat 4)',
  NOTEBOOK_FAILED: 'The notebook operation failed on the server',
  NO_RUNNING_CELL: 'No cell is running',
  TERMINAL_TITLE_TOO_LONG: 'The title is too long (at most 40 characters)',
  TERMINAL_TITLE_REQUIRED: 'A title is required',
};

const ENDED = new Set(['done', 'failed', 'stopped', 'interrupted', 'fullscreen']);
const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;
const plain = text => String(text).replace(ANSI, '');
const newCellId = () => crypto.randomBytes(4).toString('hex');

// The last `max` lines of a cell's output and how many came before them (cut by the engine or here).
function cut(lines, dropped, max) {
  const all = Array.isArray(lines) ? lines : [];
  const shown = max >= all.length ? all : all.slice(all.length - max);
  return { lines: shown, earlier: all.length - shown.length + (Number(dropped) || 0) };
}
const outputLines = ({ lines, earlier }) => [
  ...(earlier ? [`  | \u2026 ${earlier} earlier lines`] : []),
  ...lines.map(line => `  | ${plain(line)}`),
];

const seconds = ms => (Number.isFinite(ms) ? ` in ${(ms / 1000).toFixed(1)} s` : '');
const stateText = cell => (cell.state === 'done' || cell.state === 'failed' || cell.state === 'stopped'
  ? `${cell.state}${cell.exit === null || cell.exit === undefined ? '' : ` exit ${cell.exit}`}` : cell.state);

function cellLines(cell, place, { outputs, max }) {
  const head = cell.type === 'code'
    ? `#${place}  ${cell.id}  code  ${stateText(cell)}${cell.count ? `  [${cell.count}]` : ''}`
    : `#${place}  ${cell.id}  markdown`;
  const lines = [head];
  if (cell.source) for (const line of cell.source.split('\n')) lines.push(`    ${line}`);
  if (outputs && cell.type === 'code') {
    const shown = cut(cell.lines, cell.dropped, max);
    if (shown.lines.length || shown.earlier) lines.push('  output:', ...outputLines(shown));
  }
  return lines;
}

function createNotebookGroup({ parseArgs, callJson, send, readJson, failureOf, networkFailure, CliError, usage, EXIT }) {
  // Gives a code-only error of the notebook API its sentence.
  const explain = error => {
    if (!(error instanceof CliError) || !error.body) return error;
    const code = error.body.error;
    if (SENTENCES[code] && !error.body.message) {
      error.body = { ...error.body, message: SENTENCES[code] };
      error.message = `${SENTENCES[code]} (${code})`;
    }
    const candidates = Array.isArray(error.body.candidates) ? error.body.candidates : [];
    if (candidates.length) error.message = `${error.message}\n${candidates.map(item => `  ${item.id}  ${item.title}  ${item.path}`).join('\n')}`;
    return error;
  };
  const call = async (...args) => { try { return await callJson(...args); } catch (error) { throw explain(error); } };

  const number = (value, name, { min = 0, max = 1_000_000 } = {}) => {
    if (!/^\d{1,9}$/.test(value) || Number(value) < min || Number(value) > max) throw usage(`${name} is a number from ${min} to ${max}`);
    return Number(value);
  };
  const linesOf = flags => (flags.lines === undefined ? LINES_DEFAULT : number(flags.lines, '--lines'));

  const base = found => `/notebooks/t/${found.task_id}/${encodeURIComponent(found.id)}`;
  const resolve = (relay, flags, ref) => call(relay, 'GET', '/notebooks/resolve', { query: { task: flags.task, ref } });
  async function open(ctx, flags, ref) {
    const relay = ctx.relay();
    const found = await resolve(relay, flags, ref);
    return { relay, found, path: base(found) };
  }

  // The cell a word names in this document: its id, or '#n'.
  function cellOf(doc, word) {
    const place = /^#(\d{1,6})$/.exec(word);
    const cell = place ? doc.cells[Number(place[1]) - 1] : doc.cells.find(item => item.id === word);
    if (!cell) throw new CliError(`No cell ${word} in the notebook (CELL_NOT_FOUND)`, EXIT.notFound, { error: 'CELL_NOT_FOUND', message: `No cell ${word} in the notebook` });
    return cell;
  }
  const placeOf = (doc, id) => doc.cells.findIndex(cell => cell.id === id) + 1;

  // The notebook as it is now, refused when --rev names another revision.
  async function read(target, flags) {
    const doc = await call(target.relay, 'GET', target.path);
    if (flags.rev !== undefined && number(flags.rev, '--rev', { max: 999_999_999 }) !== doc.revision) {
      const message = `the notebook changed; read it again (revision ${doc.revision}, not ${flags.rev})`;
      throw new CliError(message, EXIT.usage, { error: 'NOTEBOOK_CHANGED', message });
    }
    return doc;
  }

  const applyOps = (target, ops) => call(target.relay, 'POST', `${target.path}/ops`, { body: { ops } });
  const print = (ctx, flags, value, text) => { ctx.out(flags.json ? JSON.stringify(value, null, 2) : text); return EXIT.ok; };

  function readStdin(stdin) {
    return new Promise((done, reject) => {
      if (!stdin || stdin.isTTY) { reject(usage('Nothing to read: pipe the text in, or use --source or --file')); return; }
      const chunks = [];
      let size = 0;
      stdin.on('data', chunk => {
        size += chunk.length;
        if (size > SOURCE_MAX + 2) { stdin.destroy(); reject(usage('A cell source is at most 1 MB')); return; }
        chunks.push(chunk);
      });
      stdin.on('end', () => done(Buffer.concat(chunks).toString('utf8')));
      stdin.on('error', reject);
    });
  }
  // The source of a cell: --source as given; a file or stdin with LF line ends and without the last newline.
  async function sourceOf(flags, ctx) {
    if (flags.source !== undefined && flags.file !== undefined) throw usage('Give the source once: --source, --file or stdin');
    let text;
    if (flags.source !== undefined) text = flags.source;
    else {
      if (flags.file !== undefined && flags.file !== '-') {
        const file = path.resolve(ctx.cwd, flags.file);
        let stat;
        try { stat = fs.statSync(file); } catch { throw usage(`${file} does not exist`); }
        if (!stat.isFile()) throw usage(`${file} is not a file`);
        if (stat.size > SOURCE_MAX + 2) throw usage('A cell source is at most 1 MB');
        text = fs.readFileSync(file, 'utf8');
      } else text = await readStdin(ctx.stdin);
      text = text.replace(/\r\n?/g, '\n').replace(/\n$/, '');
    }
    if (Buffer.byteLength(text) > SOURCE_MAX) throw usage('A cell source is at most 1 MB');
    return text;
  }

  // ── Commands ──
  async function list(args, ctx) {
    const { flags, positional } = parseArgs(args, { values: ['task'], bools: ['files'] });
    if (flags.help) return help(ctx);
    if (positional.length) throw usage('Usage: tcli notebook list [--task T] [--files]');
    const answer = await call(ctx.relay(), 'GET', '/notebooks/list', { query: { task: flags.task, files: flags.files ? '1' : undefined } });
    const lines = answer.notebooks.map(item => `${item.id}  ${item.title}  ${item.path}  ${item.error ? `unreadable (${item.error})` : `${item.kernel}, ${item.cells} cells`}`);
    if (!lines.length) lines.push(`Task ${answer.task.id} has no notebook (tcli notebook new)`);
    if (flags.files) {
      lines.push(answer.files.length ? 'Files not open as a notebook (tcli notebook new --file <path>):' : 'No other .ipynb file in the task folder');
      lines.push(...answer.files.map(file => `  ${file}`));
    }
    return print(ctx, flags, answer, lines.join('\n'));
  }

  async function create(args, ctx) {
    const { flags, positional } = parseArgs(args, { values: ['task', 'file'] });
    if (flags.help) return help(ctx);
    if (positional.length > 1) throw usage('Usage: tcli notebook new [title] [--task T] [--file <f.ipynb>] (quote a title with spaces)');
    const answer = await call(ctx.relay(), 'POST', '/notebooks/new', { body: { task: flags.task, title: positional[0], file: flags.file } });
    return print(ctx, flags, answer, [
      `${answer.existing ? 'Already open' : 'Created'} ${answer.id}  ${answer.title}`,
      `File: ${answer.path}`,
      `Link: ${answer.link}`,
    ].join('\n'));
  }

  async function show(args, ctx) {
    const { flags, positional } = parseArgs(args, { values: ['task', 'cell', 'lines', 'rev'], bools: ['outputs'] });
    if (flags.help) return help(ctx);
    if (positional.length !== 1) throw usage('Usage: tcli notebook show <notebook> [--outputs] [--lines N] [--cell <cell>]');
    const max = linesOf(flags);
    const target = await open(ctx, flags, positional[0]);
    const doc = await read(target, flags);
    const cells = flags.cell === undefined ? doc.cells : [cellOf(doc, flags.cell)];
    if (flags.json) {
      const shaped = cells.map(cell => {
        const place = placeOf(doc, cell.id);
        if (cell.type !== 'code') return { place, ...cell };
        const { lines, ...rest } = cell;
        if (!flags.outputs) return { place, ...rest };
        const shown = cut(lines, cell.dropped, max);
        return { place, ...rest, lines: shown.lines, earlier: shown.earlier };
      });
      return print(ctx, flags, { ...doc, cells: shaped });
    }
    const lines = [
      `${doc.title}  ${doc.path}`,
      `id ${doc.id}  revision ${doc.revision}  kernel ${doc.kernel.state} (${doc.kernel.shell})${doc.kernel.waiting_input ? ', waits for input' : ''}`,
    ];
    for (const cell of cells) lines.push(...cellLines(cell, placeOf(doc, cell.id), { outputs: flags.outputs, max }));
    if (!cells.length) lines.push('No cells');
    return print(ctx, flags, null, lines.join('\n'));
  }

  // Where a cell goes: --at N (its place afterwards), --after or --before a cell, else the end. `cells` is the list it is put into.
  function indexOf(flags, doc, cells, flagAt, fallback) {
    const given = [flags[flagAt], flags.after, flags.before].filter(value => value !== undefined);
    if (given.length > 1) throw usage(`Give one of --${flagAt}, --after and --before`);
    if (flags[flagAt] !== undefined) return number(flags[flagAt], `--${flagAt}`, { min: 1 }) - 1;
    const word = flags.after ?? flags.before;
    if (word === undefined) return fallback;
    const at = cells.findIndex(cell => cell.id === cellOf(doc, word).id);
    if (at < 0) throw usage('A cell cannot be moved next to itself');
    return flags.after !== undefined ? at + 1 : at;
  }

  async function cellAdd(args, ctx) {
    const { flags, positional } = parseArgs(args, { values: ['task', 'at', 'after', 'before', 'source', 'file', 'rev'], bools: ['markdown'] });
    if (flags.help) return help(ctx);
    if (positional.length !== 1) throw usage('Usage: tcli notebook cell add <notebook> [--at N | --after <cell> | --before <cell>] [--markdown] [--source T | --file F]');
    const source = await sourceOf(flags, ctx);
    const target = await open(ctx, flags, positional[0]);
    const doc = await read(target, flags);
    const index = Math.min(indexOf(flags, doc, doc.cells, 'at', doc.cells.length), doc.cells.length);
    const id = newCellId();
    const answer = await applyOps(target, [{ op: 'insert', index, cell: { id, type: flags.markdown ? 'markdown' : 'code', source } }]);
    return print(ctx, flags, { id, place: index + 1, revision: answer.revision }, `Added cell ${id} at #${index + 1} (revision ${answer.revision})`);
  }

  async function cellSet(args, ctx) {
    const { flags, positional } = parseArgs(args, { values: ['task', 'source', 'file', 'rev'] });
    if (flags.help) return help(ctx);
    if (positional.length !== 2) throw usage('Usage: tcli notebook cell set <notebook> <cell> [--source T | --file F]');
    const source = await sourceOf(flags, ctx);
    const target = await open(ctx, flags, positional[0]);
    const { id } = cellOf(await read(target, flags), positional[1]);
    const answer = await applyOps(target, [{ op: 'set', id, source }]);
    return print(ctx, flags, { id, revision: answer.revision }, `Changed cell ${id} (revision ${answer.revision})`);
  }

  async function cellType(args, ctx) {
    const { flags, positional } = parseArgs(args, { values: ['task', 'rev'] });
    if (flags.help) return help(ctx);
    if (positional.length !== 3 || !['code', 'markdown'].includes(positional[2])) throw usage('Usage: tcli notebook cell type <notebook> <cell> code|markdown');
    const target = await open(ctx, flags, positional[0]);
    const { id } = cellOf(await read(target, flags), positional[1]);
    const answer = await applyOps(target, [{ op: 'type', id, type: positional[2] }]);
    return print(ctx, flags, { id, type: positional[2], revision: answer.revision }, `Cell ${id} is ${positional[2]} (revision ${answer.revision})`);
  }

  async function cellMove(args, ctx) {
    const { flags, positional } = parseArgs(args, { values: ['task', 'to', 'after', 'before', 'rev'] });
    if (flags.help) return help(ctx);
    if (positional.length !== 2 || [flags.to, flags.after, flags.before].every(value => value === undefined)) {
      throw usage('Usage: tcli notebook cell move <notebook> <cell> --to N | --after <cell> | --before <cell>');
    }
    const target = await open(ctx, flags, positional[0]);
    const doc = await read(target, flags);
    const { id } = cellOf(doc, positional[1]);
    const others = doc.cells.filter(cell => cell.id !== id);
    const index = Math.min(indexOf(flags, doc, others, 'to', others.length), others.length);
    const answer = await applyOps(target, [{ op: 'move', id, index }]);
    return print(ctx, flags, { id, place: index + 1, revision: answer.revision }, `Moved cell ${id} to #${index + 1} (revision ${answer.revision})`);
  }

  async function cellRm(args, ctx) {
    const { flags, positional } = parseArgs(args, { values: ['task', 'rev'], bools: ['yes'] });
    if (flags.help) return help(ctx);
    if (positional.length < 2) throw usage('Usage: tcli notebook cell rm <notebook> <cell>... --yes');
    if (!flags.yes) throw usage('cell rm needs --yes: it deletes the cell and its output (add --yes after the user said yes)');
    const target = await open(ctx, flags, positional[0]);
    const doc = await read(target, flags);
    const ids = [...new Set(positional.slice(1).map(word => cellOf(doc, word).id))];
    const answer = await applyOps(target, ids.map(id => ({ op: 'delete', id })));
    return print(ctx, flags, { ids, revision: answer.revision }, `Removed ${ids.join(', ')} (revision ${answer.revision})`);
  }

  // Follows the notebook's event stream: { next() -> the next event, or null when the stream ended; close() }.
  function follow(relay, route) {
    return new Promise((ready, reject) => {
      const req = send(relay, 'GET', `${route}/events`, { headers: { Accept: 'text/event-stream' }, timeoutMs: STREAM_START_MS });
      req.on('timeout', () => req.destroy(Object.assign(new Error('timed out'), { code: 'TIMEOUT' })));
      req.on('error', error => reject(networkFailure(error)));
      req.on('response', async response => {
        if (response.statusCode !== 200) { reject(explain(failureOf(response.statusCode, await readJson(response).catch(() => null)))); return; }
        req.setTimeout(0);
        const events = [];
        let waiting = null;
        let ended = false;
        let buffer = '';
        const wake = () => { if (waiting && (events.length || ended)) { const done = waiting; waiting = null; done(events.length ? events.shift() : null); } };
        response.setEncoding('utf8');
        response.on('data', chunk => {
          buffer += chunk;
          for (let at = buffer.indexOf('\n\n'); at >= 0; at = buffer.indexOf('\n\n')) {
            const block = buffer.slice(0, at);
            buffer = buffer.slice(at + 2);
            if (block.startsWith('data: ')) events.push(JSON.parse(block.slice(6)));
          }
          wake();
        });
        const finish = () => { ended = true; wake(); };
        response.on('end', finish);
        response.on('error', finish);
        response.on('close', finish);
        ready({
          next: () => new Promise(done => { waiting = done; wake(); }),
          close: () => { response.destroy(); req.destroy(); },
        });
      });
      req.end();
    });
  }

  // Starts the cells and follows them until each ended (or was dropped from the queue, or deleted), or the time is over.
  async function waitFor(target, ids, timeoutS, ctx, notice) {
    const stream = await follow(target.relay, target.path);
    let timer = null;
    try {
      const busy = new Set(); // queued or running
      const ended = new Set();
      const note = (id, state) => {
        if (!ids.includes(id)) return;
        if (state === 'queued' || state === 'running') { busy.add(id); ended.delete(id); }
        else if (busy.has(id) && (ENDED.has(state) || state === 'idle')) ended.add(id);
      };
      const first = await stream.next();
      if (first) for (const cell of first.notebook.cells) note(cell.id, cell.state);
      await call(target.relay, 'POST', `${target.path}/run`, { body: { ids, wait: true } });
      const over = new Promise(done => { timer = setTimeout(done, timeoutS * 1000, 'timeout'); });
      let told = false;
      while (ended.size < ids.length) {
        const event = await Promise.race([stream.next(), over]);
        if (event === 'timeout') return { timedOut: true };
        if (!event) throw new CliError('T-Agent ended the notebook\'s event stream (was the notebook removed?); look with tcli notebook show', EXIT.server, { error: 'STREAM_ENDED' });
        if (event.type === 'cell' && event.patch.state) note(event.id, event.patch.state);
        else if (event.type === 'ops') {
          for (const op of event.ops) {
            if ((op.op === 'delete' || (op.op === 'type' && op.type === 'markdown')) && ids.includes(op.id)) ended.add(op.id);
          }
        } else if (event.type === 'kernel' && event.kernel.waiting_input && !told) {
          told = true;
          ctx.stderr.write(`${notice}\n`);
        }
      }
      return { timedOut: false };
    } finally {
      clearTimeout(timer);
      stream.close();
    }
  }

  async function run(args, ctx) {
    const { flags, positional } = parseArgs(args, { values: ['task', 'timeout', 'lines', 'rev'], bools: ['all', 'wait'] });
    if (flags.help) return help(ctx);
    const [ref, ...words] = positional;
    if (!ref || (flags.all ? words.length : !words.length)) throw usage('Usage: tcli notebook run <notebook> <cell>... | --all [--wait] [--timeout S]');
    const timeoutS = flags.timeout === undefined ? TIMEOUT_DEFAULT : number(flags.timeout, '--timeout', { min: 1, max: TIMEOUT_MAX });
    const max = linesOf(flags);
    const target = await open(ctx, flags, ref);
    const doc = await read(target, flags);
    const named = flags.all ? doc.cells : words.map(word => cellOf(doc, word));
    const ids = [...new Set(named.filter(cell => cell.type === 'code').map(cell => cell.id))];
    if (!ids.length) return print(ctx, flags, { ok: true, cells: [] }, 'Nothing to run: no code cell');
    if (!flags.wait) {
      const answer = await call(target.relay, 'POST', `${target.path}/run`, { body: { ids } });
      return print(ctx, flags, { queued: ids, kernel: answer.kernel }, `Queued ${ids.join(', ')} (kernel ${answer.kernel.state}); look with: tcli notebook show ${target.found.id} --outputs`);
    }
    const notice = `A cell seems to wait for input: tcli notebook input ${target.found.id} <text>`;
    const { timedOut } = await waitFor(target, ids, timeoutS, ctx, notice);
    const after = await call(target.relay, 'GET', target.path);
    const cells = ids.map(id => {
      const cell = after.cells.find(item => item.id === id);
      if (!cell || cell.type !== 'code') return { id, state: 'removed', exit: null, duration_ms: null, lines: [], earlier: 0 };
      // A cell that was dropped from the queue is idle and keeps its earlier output: none of it is this run's.
      const shown = cell.state === 'idle' || cell.state === 'queued' ? { lines: [], earlier: 0 } : cut(cell.lines, cell.dropped, max);
      return { id, place: placeOf(after, id), state: cell.state, exit: cell.exit, duration_ms: cell.duration_ms, ...shown };
    });
    const ok = !timedOut && cells.every(cell => cell.state === 'done' && cell.exit === 0);
    const lines = [];
    for (const cell of cells) {
      const what = cell.state === 'idle' ? 'not run (an earlier cell did not succeed, or it was stopped)'
        : cell.state === 'running' || cell.state === 'queued' ? (cell.state === 'running' ? 'still running' : 'still queued')
          : `${stateText(cell)}${seconds(cell.duration_ms)}`;
      lines.push(`${cell.place ? `#${cell.place}  ` : ''}${cell.id}  ${what}`, ...outputLines(cell));
    }
    if (timedOut) {
      lines.push(`Still running after ${timeoutS} s; the cells go on. Look: tcli notebook show ${target.found.id} --outputs   Stop: tcli notebook interrupt ${target.found.id}`);
      if (after.kernel.waiting_input) lines.push(notice);
    }
    ctx.out(flags.json ? JSON.stringify({ ok, timed_out: timedOut, cells }, null, 2) : lines.join('\n'));
    return ok ? EXIT.ok : EXIT.usage;
  }

  async function input(args, ctx) {
    const { flags, positional } = parseArgs(args, { values: ['task'], bools: ['enter'] });
    if (flags.help) return help(ctx);
    if (positional.length !== 2) throw usage('Usage: tcli notebook input <notebook> <text> (quote the text; "" sends only Enter)');
    if (positional[1].length > INPUT_MAX) throw usage('The input is at most 64 KB');
    const target = await open(ctx, flags, positional[0]);
    await call(target.relay, 'POST', `${target.path}/input`, { body: { text: positional[1] } });
    return print(ctx, flags, { ok: true }, 'Sent the text and Enter');
  }

  const kernelCommand = (action, done) => async (args, ctx) => {
    const { flags, positional } = parseArgs(args, { values: ['task'] });
    if (flags.help) return help(ctx);
    if (positional.length !== 1) throw usage(`Usage: tcli notebook ${action} <notebook>`);
    const target = await open(ctx, flags, positional[0]);
    const answer = await call(target.relay, 'POST', `${target.path}/${action}`, { body: {} });
    return print(ctx, flags, answer, `${done} (kernel ${answer.kernel.state})`);
  };

  async function clear(args, ctx) {
    const { flags, positional } = parseArgs(args, { values: ['task', 'rev'] });
    if (flags.help) return help(ctx);
    const [ref, ...words] = positional;
    if (!ref) throw usage('Usage: tcli notebook clear <notebook> [<cell>...]');
    const target = await open(ctx, flags, ref);
    const doc = await read(target, flags);
    const ids = words.map(word => cellOf(doc, word).id);
    const answer = await call(target.relay, 'POST', `${target.path}/clear`, { body: ids.length ? { ids } : {} });
    return print(ctx, flags, answer, ids.length ? `Cleared the output of ${ids.join(', ')}` : 'Cleared every output');
  }

  async function rename(args, ctx) {
    const { flags, positional } = parseArgs(args, { values: ['task'] });
    if (flags.help) return help(ctx);
    if (positional.length !== 2) throw usage('Usage: tcli notebook rename <notebook> <title> (quote a title with spaces)');
    const target = await open(ctx, flags, positional[0]);
    const answer = await call(target.relay, 'PATCH', target.path, { body: { title: positional[1] } });
    return print(ctx, flags, answer, `Renamed ${answer.id} to ${answer.title} (the file stays ${answer.path})`);
  }

  async function rm(args, ctx) {
    const { flags, positional } = parseArgs(args, { values: ['task'], bools: ['yes'] });
    if (flags.help) return help(ctx);
    if (positional.length !== 1) throw usage('Usage: tcli notebook rm <notebook> --yes');
    if (!flags.yes) throw usage('rm needs --yes: it ends the shell and removes the notebook session; the file is kept (add --yes after the user said yes)');
    const target = await open(ctx, flags, positional[0]);
    const answer = await call(target.relay, 'DELETE', target.path);
    return print(ctx, flags, answer, `Removed ${answer.id}  ${answer.title}. The file is kept: ${answer.file}`);
  }

  function help(ctx) { (ctx.stdout || process.stdout).write(HELP); return EXIT.ok; }

  const cellCommands = { add: cellAdd, set: cellSet, type: cellType, move: cellMove, rm: cellRm };
  const commands = {
    list, new: create, show, run, input, clear, rename, rm,
    interrupt: kernelCommand('interrupt', 'Interrupt sent'),
    restart: kernelCommand('restart', 'New shell started'),
    stop: kernelCommand('stop', 'Shell stopped'),
  };

  return {
    help: HELP,
    async run(command, args, ctx) {
      if (command === 'cell') {
        const [sub, ...rest] = args;
        if (sub === '--help' || sub === 'help') return help(ctx);
        if (!sub || !Object.hasOwn(cellCommands, sub)) throw usage('Usage: tcli notebook cell add|set|type|move|rm; see tcli notebook help');
        return cellCommands[sub](rest, ctx);
      }
      if (Object.hasOwn(commands, command)) return commands[command](args, ctx);
      throw usage(`Unknown command "notebook ${command}"; see tcli notebook help`);
    },
  };
}

module.exports = { createNotebookGroup, HELP, cut };
