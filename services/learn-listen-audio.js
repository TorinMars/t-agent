// The audio of a listening track ("Audio of a track" in docs/design/learn-english-listen.md): the WAV of each line (made by the Bailian voice,
// services/learn-speech.js) read by its chunks, its PCM put one after the other with silence between the lines, written as one WAV, and the files
// kept in a bounded disk cache. Pure helpers plus the cache; no network.
// - parseWav(buffer) -> { format: { audioFormat, channels, sampleRate, bits, blockAlign, byteRate }, pcm }: walks the RIFF chunks (the header is not
//   assumed to be 44 bytes: a LIST or fact chunk may come before `data`), PCM only (format 1, or WAVE_FORMAT_EXTENSIBLE with the PCM sub-format).
//   A `data` size larger than the file (a streamed WAV writes 0xFFFFFFFF) is read to the end of the file.
// - joinWav(parts, { sameGapMs, changeGapMs }) -> { wav, cues: [{ i, start, end }], duration }: every part must have the format of the first.
// - createListenCache({ dir, maxBytes }): <name>.wav with its <name>.json (the cues) in `dir` (0700, files 0600, written through a temporary file and
//   a rename); the least recently played pairs are removed once the files hold more than maxBytes.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const SAME_GAP_MS = 350;
const CHANGE_GAP_MS = 600;
const MAX_TRACK_BYTES = 32 * 1024 * 1024;
const MAX_CACHE_BYTES = 200 * 1024 * 1024;
const PCM = 1;
const EXTENSIBLE = 0xfffe;

const wavError = reason => Object.assign(new Error(`WAV_${reason}`), { reason });

function parseWav(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) throw wavError('SHORT');
  if (buffer.toString('latin1', 0, 4) !== 'RIFF' || buffer.toString('latin1', 8, 12) !== 'WAVE') throw wavError('NOT_RIFF');
  let offset = 12;
  let format = null;
  let pcm = null;
  while (offset + 8 <= buffer.length) {
    const id = buffer.toString('latin1', offset, offset + 4);
    const size = buffer.readUInt32LE(offset + 4);
    const start = offset + 8;
    if (id === 'fmt ') {
      if (size < 16 || start + 16 > buffer.length) throw wavError('FMT');
      let audioFormat = buffer.readUInt16LE(start);
      if (audioFormat === EXTENSIBLE && size >= 40 && start + 26 <= buffer.length) audioFormat = buffer.readUInt16LE(start + 24);
      format = {
        audioFormat, channels: buffer.readUInt16LE(start + 2), sampleRate: buffer.readUInt32LE(start + 4), byteRate: buffer.readUInt32LE(start + 8),
        blockAlign: buffer.readUInt16LE(start + 12), bits: buffer.readUInt16LE(start + 14),
      };
    } else if (id === 'data') {
      if (!format) throw wavError('DATA_BEFORE_FMT');
      const end = start + size > buffer.length ? buffer.length : start + size;
      pcm = buffer.subarray(start, end);
      break;
    }
    offset = start + size + (size % 2);
  }
  if (!format) throw wavError('NO_FMT');
  if (!pcm) throw wavError('NO_DATA');
  const { audioFormat, channels, sampleRate, bits, blockAlign } = format;
  if (audioFormat !== PCM) throw wavError('NOT_PCM');
  if (![8, 16, 24, 32].includes(bits) || channels < 1 || channels > 8 || sampleRate < 8000 || sampleRate > 192000) throw wavError('FORMAT');
  if (blockAlign !== channels * (bits / 8)) throw wavError('BLOCK_ALIGN');
  const whole = pcm.length - (pcm.length % blockAlign);
  return { format: { audioFormat, channels, sampleRate, bits, blockAlign, byteRate: sampleRate * blockAlign }, pcm: pcm.subarray(0, whole) };
}

// The canonical 44-byte header of a PCM WAV with `dataLength` bytes of samples.
function wavHeader(format, dataLength) {
  const head = Buffer.alloc(44);
  head.write('RIFF', 0, 'latin1');
  head.writeUInt32LE(36 + dataLength, 4);
  head.write('WAVE', 8, 'latin1');
  head.write('fmt ', 12, 'latin1');
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(PCM, 20);
  head.writeUInt16LE(format.channels, 22);
  head.writeUInt32LE(format.sampleRate, 24);
  head.writeUInt32LE(format.sampleRate * format.blockAlign, 28);
  head.writeUInt16LE(format.blockAlign, 32);
  head.writeUInt16LE(format.bits, 34);
  head.write('data', 36, 'latin1');
  head.writeUInt32LE(dataLength, 40);
  return head;
}

// Silence of `ms` milliseconds in `format` (whole sample frames; 8-bit PCM is unsigned, so its silence is 128).
function silence(format, ms) {
  const frames = Math.round((ms / 1000) * format.sampleRate);
  return Buffer.alloc(frames * format.blockAlign, format.bits === 8 ? 0x80 : 0);
}

const seconds = (bytes, format) => Math.round((bytes / (format.sampleRate * format.blockAlign)) * 1000) / 1000;

// `parts`: [{ wav: Buffer, speaker }] in order. Between two lines: `sameGapMs` of silence when the speaker stays, `changeGapMs` when it changes.
function joinWav(parts, { sameGapMs = SAME_GAP_MS, changeGapMs = CHANGE_GAP_MS, maxBytes = MAX_TRACK_BYTES } = {}) {
  if (!Array.isArray(parts) || !parts.length) throw wavError('NO_PARTS');
  const read = parts.map(part => ({ ...parseWav(part.wav), speaker: part.speaker }));
  const format = read[0].format;
  for (const item of read) {
    const other = item.format;
    if (other.sampleRate !== format.sampleRate || other.channels !== format.channels || other.bits !== format.bits) throw wavError('MIXED_FORMATS');
  }
  const pieces = [];
  const cues = [];
  let length = 0;
  read.forEach((item, index) => {
    if (index > 0) {
      const gap = silence(format, item.speaker === read[index - 1].speaker ? sameGapMs : changeGapMs);
      pieces.push(gap);
      length += gap.length;
    }
    const start = length;
    pieces.push(item.pcm);
    length += item.pcm.length;
    cues.push({ i: index, start: seconds(start, format), end: seconds(length, format) });
  });
  if (length + 44 > maxBytes) throw wavError('TOO_LARGE');
  return { wav: Buffer.concat([wavHeader(format, length), ...pieces], 44 + length), cues, duration: seconds(length, format) };
}

const NAME = /^[0-9a-f]{64}$/;
const FILE = /^([0-9a-f]{64})\.(wav|json)$/;
const cacheName = (...parts) => crypto.createHash('sha256').update(parts.join('\n')).digest('hex');

function createListenCache({ dir, maxBytes = MAX_CACHE_BYTES, log = console } = {}) {
  if (!dir) throw new Error('createListenCache needs dir');
  const fileOf = (name, ext) => path.join(dir, `${name}.${ext}`);
  function write(file, data) {
    const temp = path.join(dir, `.${path.basename(file)}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`);
    fs.writeFileSync(temp, data, { mode: 0o600 });
    fs.renameSync(temp, file);
  }
  // { wav, meta } of a cached track (played now: the newest for the eviction), or null.
  function get(name) {
    if (!NAME.test(name)) return null;
    let wav;
    let meta;
    try {
      wav = fs.readFileSync(fileOf(name, 'wav'));
      meta = JSON.parse(fs.readFileSync(fileOf(name, 'json'), 'utf8'));
    } catch { return null; }
    if (wav.length < 44 || wav.toString('latin1', 0, 4) !== 'RIFF' || !meta || typeof meta !== 'object') { remove(name); return null; }
    const at = new Date();
    for (const ext of ['wav', 'json']) { try { fs.utimesSync(fileOf(name, ext), at, at); } catch { /* still served */ } }
    return { wav, meta };
  }
  function put(name, wav, meta) {
    if (!NAME.test(name)) return;
    try {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      write(fileOf(name, 'json'), JSON.stringify(meta));
      write(fileOf(name, 'wav'), wav);
      trim();
    } catch (error) {
      log.warn(`[learn-listen] the audio could not be cached: ${error && error.code ? error.code : 'error'}`);
    }
  }
  function remove(name) {
    for (const ext of ['wav', 'json']) { try { fs.unlinkSync(fileOf(name, ext)); } catch { /* gone */ } }
  }
  // Removes the least recently played tracks (a .wav and its .json together) until the cache holds at most maxBytes; old temporary files too.
  function trim() {
    let names;
    try { names = fs.readdirSync(dir); } catch { return; }
    const entries = new Map();
    let total = 0;
    for (const file of names) {
      let stat;
      try { stat = fs.statSync(path.join(dir, file)); } catch { continue; }
      if (file.endsWith('.tmp')) { if (Date.now() - stat.mtimeMs > 60_000) { try { fs.unlinkSync(path.join(dir, file)); } catch { /* gone */ } } continue; }
      const match = FILE.exec(file);
      if (!match) continue;
      const entry = entries.get(match[1]) || { name: match[1], size: 0, at: 0 };
      entry.size += stat.size;
      if (match[2] === 'wav') entry.at = stat.mtimeMs;
      entries.set(match[1], entry);
      total += stat.size;
    }
    const sorted = [...entries.values()].sort((a, b) => a.at - b.at);
    for (const entry of sorted) {
      if (total <= maxBytes) break;
      remove(entry.name);
      total -= entry.size;
    }
  }
  function stats() {
    let names;
    try { names = fs.readdirSync(dir).filter(file => FILE.test(file)); } catch { return { files: 0, bytes: 0 }; }
    let bytes = 0;
    for (const file of names) { try { bytes += fs.statSync(path.join(dir, file)).size; } catch { /* gone */ } }
    return { files: names.length, bytes };
  }
  return { get, put, trim, stats, remove };
}

// The byte range of a Range header for a file of `size` bytes: { start, end } (inclusive), null for no usable range (the whole file, 200), or
// 'unsatisfiable' (416). Only one range is served; several ranges are answered with the whole file, as RFC 9110 allows.
function parseRange(header, size) {
  if (typeof header !== 'string' || !header.trim()) return null;
  const match = /^\s*bytes\s*=\s*(.+)$/i.exec(header);
  if (!match) return null;
  const ranges = match[1].split(',').map(item => item.trim()).filter(Boolean);
  if (ranges.length !== 1) return null;
  const one = /^(\d*)-(\d*)$/.exec(ranges[0]);
  if (!one || (one[1] === '' && one[2] === '')) return null;
  if (one[1] === '') {
    const suffix = Number(one[2]);
    if (!suffix) return 'unsatisfiable';
    return { start: Math.max(0, size - suffix), end: size - 1 };
  }
  const start = Number(one[1]);
  const end = one[2] === '' ? size - 1 : Math.min(Number(one[2]), size - 1);
  if (start >= size || end < start) return 'unsatisfiable';
  return { start, end };
}

module.exports = { parseWav, wavHeader, silence, joinWav, createListenCache, parseRange, cacheName, SAME_GAP_MS, CHANGE_GAP_MS, MAX_CACHE_BYTES, MAX_TRACK_BYTES };
