// The model catalog file Codex needs for a provider (`model_catalog_json`; "Codex model catalog" in docs/design/agent-backends.md).
//   catalogPath(backend, config, { run, dir, codexPath, log }) -> the path of the catalog file of `backend` (and region), or null
// T-Agent does not ship a copy of the providers' catalogs. It asks the installed Codex for its own bundled catalog (`codex debug models --bundled`, no network),
// takes the listed model with the lowest `priority` as the template (its instructions and tool settings are Codex's own, as in the providers' files), and
// overrides the fields the registry names per model (lib/agent-backends.js `models`). The file holds no secret: only registry values and Codex's own text.
// null is the neutral answer on any failure (the flag is then left out and Codex uses its fallback metadata); one line is logged for it.
// Synchronous on purpose: the launch of a terminal builds its command in one step. The dump is cached per Codex binary (path, size, mtime), so only the first
// call of a binary runs it (timeout 10 s).
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { BACKENDS, regionOf } = require('./agent-backends');

const DUMP_TIMEOUT_MS = 10000;
const DUMP_MAX_BYTES = 64 * 1024 * 1024;
const FILE_MODE = 0o644;
const DIR_MODE = 0o755;

const dumps = new Map(); // `${codexPath}:${size}:${mtimeMs}` -> the template model (an object)

// The first executable called `codex` on PATH (or `codexPath` when given).
function findCodex(codexPath, env = process.env) {
  if (codexPath) return codexPath;
  for (const dir of String(env.PATH || '').split(path.delimiter).filter(Boolean)) {
    const file = path.join(dir, 'codex');
    try { if (fs.statSync(file).isFile()) return file; } catch { /* next */ }
  }
  return null;
}

// Default `run`: the stdout of `codex debug models --bundled`, or throws.
function defaultRun(codex) {
  const out = spawnSync(codex, ['debug', 'models', '--bundled'], { encoding: 'utf8', timeout: DUMP_TIMEOUT_MS, maxBuffer: DUMP_MAX_BYTES, stdio: ['ignore', 'pipe', 'ignore'] });
  if (out.error) throw out.error;
  if (out.status !== 0) throw new Error(`exit code ${out.status}`);
  return out.stdout;
}

// The model with the lowest `priority` of a dump (a JSON text), or throws when the dump is no catalog.
function templateOf(text) {
  const models = JSON.parse(text).models;
  if (!Array.isArray(models)) throw new Error('no models list');
  const listed = models.filter(model => model && typeof model === 'object' && typeof model.slug === 'string');
  if (!listed.length) throw new Error('no model in the dump');
  return listed.reduce((best, model) => ((Number(model.priority) || 0) < (Number(best.priority) || 0) ? model : best));
}

// The template of this Codex binary; cached while the file (path, size, mtime) is the same. `run` (injected in tests) gets no arguments and returns the text.
function template(codexPath, run) {
  const codex = findCodex(codexPath);
  let key = null;
  if (codex) {
    try { const stat = fs.statSync(codex); key = `${codex}:${stat.size}:${stat.mtimeMs}`; } catch { key = null; }
  }
  if (key && dumps.has(key)) return dumps.get(key);
  const text = run ? run() : (codex ? defaultRun(codex) : (() => { throw new Error('codex not found'); })());
  const found = templateOf(String(text));
  if (key) dumps.set(key, found);
  return found;
}

// The catalog's models of a backend: the registry's override models on the template, plus one for a model name the person typed that the registry does not know
// (it takes the main model's overrides, so a picked custom name still has a context size and tool settings).
function modelsOf(backend, config, base) {
  const specs = BACKENDS[backend].codex;
  const wanted = String((config && config.codexModel) || '').trim();
  const overrides = Object.values(specs.models).map(model => ({ ...model }));
  if (wanted && !specs.models[wanted]) {
    const main = specs.models[specs.model] || overrides[0];
    overrides.push({ ...main, slug: wanted, display_name: wanted, description: wanted, priority: overrides.length + 1 });
  }
  return overrides.map(override => ({ ...base, ...override, input_modalities: [...override.input_modalities], supported_reasoning_levels: override.supported_reasoning_levels.map(level => ({ ...level })) }));
}

function writeAtomic(file, text) {
  try { if (fs.readFileSync(file, 'utf8') === text && (fs.statSync(file).mode & 0o777) === FILE_MODE) return; } catch { /* write it */ }
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmp, text, { mode: FILE_MODE });
    fs.chmodSync(tmp, FILE_MODE); // the umask may have taken bits
    fs.renameSync(tmp, file);
  } catch (error) {
    try { fs.unlinkSync(tmp); } catch { /* gone */ }
    throw error;
  }
}

function defaultDir() {
  return path.join(require('./data-home').resolveDataHome().root, 'codex-backends');
}

function catalogPath(backend, config = {}, { run, dir, codexPath, log = message => console.warn(message) } = {}) {
  try {
    if (!Object.hasOwn(BACKENDS, backend)) throw new Error(`unknown backend ${backend}`);
    const region = regionOf(backend, config);
    const folder = dir || defaultDir();
    const base = template(codexPath, run);
    const text = `${JSON.stringify({ models: modelsOf(backend, config, base) }, null, 2)}\n`;
    fs.mkdirSync(folder, { recursive: true, mode: DIR_MODE });
    const file = path.join(folder, `${backend}${region ? `-${region.id}` : ''}.json`);
    writeAtomic(file, text);
    return file;
  } catch (error) {
    try { log(`Codex model catalog for ${backend} not built (${error && error.message ? error.message : error}); Codex uses its fallback metadata.`); } catch { /* logging must not fail the launch */ }
    return null;
  }
}

function resetCache() { dumps.clear(); }

module.exports = { catalogPath, resetCache, templateOf };
