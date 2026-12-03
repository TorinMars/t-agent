// `tcli browser download wait | list | get` ("Downloads" in docs/design/browser-downloads.md): the files the actions of this session made the
// browser download. `wait` and `list` ask the extension (downloads.wait, downloads.list); `get` streams the file from the relay
// (routes/browser-downloads.js) into the terminal's working folder.
// `h` is the helper set of scripts/tcli.js (send, readJson, failureOf, networkFailure, CliError, usage, EXIT, humanSize); `tools` are the
// helpers of scripts/tcli-browser.js ({ cmd, request, print, common, timeoutOf, prune }). Returns { wait, list, get } as command specs
// ({ values, bools, multi, run(ctx, flags, positional) }). Node built-ins only.
const fs = require('node:fs');
const path = require('node:path');

const DEFAULT_WAIT_MS = 30_000;
const MAX_WAIT_MS = 110_000; // the limit of the extension
const OPEN_TIMEOUT_MS = 45_000; // until the file starts; reading it has no time limit
const NAME_MAX_BYTES = 200;

function createDownloadCommands(h, { cmd, print, common, timeoutOf, prune }) {
  const { send, readJson, failureOf, networkFailure, CliError, usage, EXIT, humanSize } = h;

  // A name from a page or a header is shown on one line, without control characters (a terminal escape in a file name does nothing).
  const clean = (text, max = 200) => String(text === undefined || text === null ? '' : text).replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
  const nameOf = entry => clean(entry.filename) || clean(String(entry.url || '').split(/[?#]/)[0].split('/').pop()) || 'a file';
  const percent = entry => (Number.isFinite(entry.bytes_total) && entry.bytes_total > 0 ? Math.min(99, Math.floor(((entry.bytes_received || 0) / entry.bytes_total) * 100)) : null);
  // No --tab: the whole session, so null (the relay would otherwise add the tab this terminal used last).
  const scope = flags => ({ ...common(flags), ...(flags.tab === undefined ? { tab_id: null } : {}) });

  const waitText = answer => {
    const entry = answer.download;
    if (answer.done && entry.state === 'complete') return `Downloaded ${nameOf(entry)} (${humanSize(entry.bytes_total ?? entry.bytes_received)}) · ${entry.download_id}`;
    if (answer.done) return `Download failed: ${nameOf(entry)} (${clean(entry.error, 60) || 'UNKNOWN'}) · ${entry.download_id}`;
    if (entry.asking) return `Waiting for the person to allow the download of ${nameOf(entry)} · ${entry.download_id}; run it again`;
    const done = percent(entry);
    return `Still downloading ${nameOf(entry)} (${done === null ? `${humanSize(entry.bytes_received || 0)} so far` : `${done}%`}) · ${entry.download_id}; run it again`;
  };
  const wait = {
    async run(ctx, flags, positional) {
      if (positional.length) throw usage('Usage: tcli browser download wait [--tab T] [--timeout MS]');
      const ms = timeoutOf(flags) ?? DEFAULT_WAIT_MS;
      if (ms > MAX_WAIT_MS) throw usage(`--timeout is at most ${MAX_WAIT_MS} for download wait; run it again to keep waiting`);
      const answer = await cmd(ctx, 'downloads.wait', { ...scope(flags), timeout_ms: ms }, { timeoutMs: ms + 5000 });
      print(ctx, flags, answer, waitText);
      return answer && answer.done && answer.download && answer.download.state !== 'complete' ? EXIT.usage : EXIT.ok;
    },
  };

  const pad = (value, width) => String(value).padEnd(width);
  const listLine = entry => {
    const size = Number.isFinite(entry.bytes_total) ? humanSize(entry.bytes_total) : Number.isFinite(entry.bytes_received) && entry.bytes_received ? `${humanSize(entry.bytes_received)}+` : '-';
    const state = entry.state === 'in_progress' ? (percent(entry) === null ? 'in progress' : `${percent(entry)}%`) : entry.state === 'failed' ? `failed ${clean(entry.error, 30)}`.trim() : entry.state;
    return `${pad(entry.download_id, 7)} ${pad(state, 12)} ${pad(size, 9)} ${pad(nameOf(entry), 30)} ${clean(entry.url, 120)}`.trimEnd();
  };
  const list = {
    async run(ctx, flags, positional) {
      if (positional.length) throw usage('Usage: tcli browser download list [--tab T]');
      const answer = await cmd(ctx, 'downloads.list', scope(flags));
      return print(ctx, flags, answer, result => {
        const downloads = (result && result.downloads) || [];
        return downloads.length ? downloads.map(listLine).join('\n') : 'No downloads for this session (only downloads that follow a tcli browser action are tracked)';
      });
    },
  };

  // The name a file gets in the working folder when -o is not given: the browser's file name, unless it could leave the folder or hide itself.
  function safeName(name, id) {
    const text = String(name || '');
    if (!text || text === '.' || text === '..' || text.startsWith('.') || /[\\/\u0000-\u001f\u007f]/.test(text) || Buffer.byteLength(text) > NAME_MAX_BYTES) return `download-${id}`;
    return text;
  }
  function target(ctx, flags, name, id) {
    const fallback = safeName(name, id);
    if (flags.output === undefined || flags.output === '-') {
      if (flags.output === '-') throw usage('download get writes a file: give -o file, or leave -o out to use the downloaded name');
      return path.resolve(ctx.cwd, fallback);
    }
    const file = path.resolve(ctx.cwd, flags.output);
    try { if (fs.statSync(file).isDirectory()) return path.join(file, fallback); } catch {/* A new file. */}
    return file;
  }
  // GET the file and resolve with the response once it answered 200; anything else rejects with the server's error.
  function open(ctx, id, flags) {
    return new Promise((resolve, reject) => {
      const req = send(ctx.relay(), 'GET', `/browser/downloads/${encodeURIComponent(id)}/file`, {
        timeoutMs: OPEN_TIMEOUT_MS, query: { browser: flags.browser }, headers: { Accept: 'application/octet-stream, application/json' },
      });
      req.on('timeout', () => req.destroy(Object.assign(new Error('timed out'), { code: 'TIMEOUT' })));
      req.on('error', error => reject(error instanceof CliError ? error : networkFailure(error)));
      req.on('response', async response => {
        if (response.statusCode !== 200) {
          try { reject(failureOf(response.statusCode, await readJson(response))); } catch (error) { reject(networkFailure(error)); }
          return;
        }
        req.setTimeout(0);
        resolve(response);
      });
      req.end();
    });
  }
  const get = {
    values: ['output'], bools: ['force'],
    async run(ctx, flags, positional) {
      if (positional.length !== 1 || !/^d_\d+$/.test(positional[0])) throw usage('Usage: tcli browser download get <id> [-o file] [--force]   (the id is d_17, from download wait or download list)');
      const id = positional[0];
      const response = await open(ctx, id, flags);
      let name = '';
      try { name = decodeURIComponent(String(response.headers['x-t-agent-filename'] || '')); } catch {/* A broken name: the fallback is used. */}
      let file;
      try { file = target(ctx, flags, name, id); } catch (error) { response.destroy(); throw error; }
      if (!flags.force && fs.existsSync(file)) { response.destroy(); throw usage(`${path.relative(ctx.cwd, file) || file} exists; add --force to overwrite it`); }
      const expected = Number(response.headers['content-length']);
      const part = `${file}.tcli-part-${process.pid}`;
      let size = 0;
      try {
        const out = fs.createWriteStream(part, { mode: 0o600, flags: 'w' });
        await new Promise((resolve, reject) => {
          out.on('error', error => reject(new CliError(`Cannot write: ${error.message}`, EXIT.usage)));
          response.on('error', error => reject(networkFailure(error)));
          response.on('aborted', () => reject(networkFailure(Object.assign(new Error('connection closed'), { code: 'ECONNRESET' }))));
          response.on('data', chunk => { size += chunk.length; });
          out.on('finish', resolve);
          response.pipe(out);
        });
        if (Number.isFinite(expected) && size !== expected) throw networkFailure(Object.assign(new Error('incomplete download'), { code: 'INCOMPLETE' }));
        // Without --force the file is linked into place: it fails when something appeared there since the check above.
        if (flags.force) fs.renameSync(part, file);
        else {
          try { fs.linkSync(part, file); } catch (error) { if (error.code === 'EEXIST') throw usage(`${path.relative(ctx.cwd, file) || file} exists; add --force to overwrite it`); throw new CliError(`Cannot write: ${error.message}`, EXIT.usage); }
          fs.rmSync(part, { force: true });
        }
      } catch (error) {
        response.destroy();
        fs.rmSync(part, { force: true });
        throw error;
      }
      const shown = path.relative(ctx.cwd, file);
      const label = shown && !shown.startsWith('..') && !path.isAbsolute(shown) ? shown : file;
      ctx.out(flags.json ? JSON.stringify(prune({ download_id: id, file, size, filename: name || undefined })) : `Saved ${label} (${humanSize(size)})`);
      return EXIT.ok;
    },
  };

  return { wait, list, get };
}

module.exports = { createDownloadCommands };
