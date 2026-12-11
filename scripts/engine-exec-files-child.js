#!/usr/bin/env node
// Copies one file for services/engine-exec.js, as the dropped terminal user when the parent spawned it with that uid/gid ("Copying files" in
// docs/design/engine-exec.md).
//   engine-exec-files-child.js put <absolute path> <mode octal or ''> <mkdir 0|1> <size>   the file arrives on stdin; the answer is one JSON line on stdout
//   engine-exec-files-child.js get <absolute path>                                          one JSON header line `{ size }`, then exactly `size` bytes
// A put writes a temporary file beside the target, checks that exactly `size` bytes came, and renames it over the target, so a copy that stops
// half way leaves nothing. The answers are `{ ok: true, path, bytes, mode }` or `{ error: CODE }`.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const [op, target, modeArg = '', mkdirArg = '0', sizeArg = ''] = process.argv.slice(2);
const write = message => fs.writeSync(1, `${JSON.stringify(message)}\n`);
const codeOf = error => {
  const code = error && error.code;
  if (code === 'ENOENT') return 'NOT_FOUND';
  if (code === 'EACCES' || code === 'EPERM') return 'PERMISSION_DENIED';
  if (code === 'ENOTDIR') return 'NOT_A_DIRECTORY';
  if (code === 'EISDIR') return 'IS_DIRECTORY';
  if (code === 'ENOSPC' || code === 'EDQUOT') return 'DISK_FULL';
  if (/^[A-Z0-9_]+$/.test((error && error.message) || '')) return error.message;
  return 'FILE_FAILED';
};

function get() {
  let fd;
  try {
    fd = fs.openSync(target, 'r');
    const info = fs.fstatSync(fd);
    if (info.isDirectory()) { write({ error: 'IS_DIRECTORY' }); return; }
    if (!info.isFile()) { write({ error: 'NOT_A_REGULAR_FILE' }); return; }
    write({ size: info.size, mode: info.mode & 0o7777, mtime: info.mtime.toISOString() });
    let left = info.size;
    const buffer = Buffer.alloc(64 * 1024);
    const next = () => {
      if (left <= 0) { fs.closeSync(fd); return; }
      fs.read(fd, buffer, 0, Math.min(buffer.length, left), null, (error, count) => {
        if (error || count === 0) { process.exit(2); return; } // the file shrank or failed: the parent sees fewer bytes than announced
        left -= count;
        const chunk = Buffer.from(buffer.subarray(0, count));
        if (process.stdout.write(chunk)) next(); else process.stdout.once('drain', next);
      });
    };
    next();
  } catch (error) {
    if (fd !== undefined) { try { fs.closeSync(fd); } catch { /* closed */ } }
    write({ error: codeOf(error) });
  }
}

function put() {
  const size = /^\d{1,13}$/.test(sizeArg) ? Number(sizeArg) : NaN;
  if (!path.isAbsolute(target) || !Number.isSafeInteger(size)) { write({ error: 'INVALID_ARGUMENT' }); return; }
  let tmp = null;
  let fd = null;
  const cleanup = () => {
    if (fd !== null) { try { fs.closeSync(fd); } catch { /* closed */ } fd = null; }
    if (tmp) { try { fs.unlinkSync(tmp); } catch { /* gone */ } tmp = null; }
  };
  const fail = error => { cleanup(); write({ error: codeOf(error) }); process.exitCode = 0; process.stdin.destroy(); };
  try {
    const folder = path.dirname(target);
    if (mkdirArg === '1') fs.mkdirSync(folder, { recursive: true, mode: 0o755 });
    // A symbolic link is written through, like scp does: the temporary file goes beside the real file.
    let dest = target;
    let existingMode = null;
    try {
      dest = fs.realpathSync(target);
      const info = fs.statSync(dest);
      if (info.isDirectory()) { write({ error: 'IS_DIRECTORY' }); return; }
      existingMode = info.mode & 0o7777;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      dest = path.join(fs.realpathSync(folder), path.basename(target));
    }
    const mode = modeArg ? parseInt(modeArg, 8) : existingMode !== null ? existingMode : 0o644;
    tmp = path.join(path.dirname(dest), `.${path.basename(dest)}.tagent-${process.pid}-${crypto.randomBytes(4).toString('hex')}.tmp`);
    fd = fs.openSync(tmp, 'wx', 0o600);
    let bytes = 0;
    let broken = false;
    process.stdin.on('data', chunk => {
      if (broken) return;
      bytes += chunk.length;
      if (bytes > size) { broken = true; fail(new Error('SIZE_MISMATCH')); return; }
      try { fs.writeSync(fd, chunk); } catch (error) { broken = true; fail(error); }
    });
    process.stdin.on('error', () => { if (!broken) { broken = true; fail(new Error('INCOMPLETE_UPLOAD')); } });
    process.stdin.on('end', () => {
      if (broken) return;
      try {
        if (bytes !== size) throw new Error('INCOMPLETE_UPLOAD');
        fs.fsyncSync(fd);
        fs.fchmodSync(fd, mode);
        fs.closeSync(fd);
        fd = null;
        fs.renameSync(tmp, dest);
        tmp = null;
        write({ ok: true, path: dest, bytes, mode });
      } catch (error) { fail(error); }
    });
    process.on('SIGTERM', () => { cleanup(); process.exit(143); });
  } catch (error) {
    fail(error);
  }
}

if (op === 'get' && path.isAbsolute(target || '')) get();
else if (op === 'put') put();
else write({ error: 'INVALID_ARGUMENT' });
