#!/usr/bin/env node
'use strict';
// Local check of "Codex on a provider" with the REAL `codex` binary and no real key (docs/design/agent-backends.md, "The local check with the real Codex").
// Not part of the test suite (Codex is not installed in CI). Usage: node scripts/check-codex-provider.cjs [--codex <path>] [--json]
//
// Everything runs in a temporary folder: HOME and CODEX_HOME point there, so the person's ~/.codex is never read or written. The "providers" are
// fake Responses servers on 127.0.0.1 that stream one assistant message. The check answers:
//   1. A first turn on provider ta-deepseek: the request path, the Authorization header (from env_key), the model, the catalog accepted.
//   2. `codex exec resume <id>` and `codex resume <id>` with provider ta-glm on a second fake: is the session found, and what is sent.
//   3. A resume back on a third fake that stands for Official (a custom provider id), with and without `-m`: which model goes out.

const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const args = process.argv.slice(2);
const flag = (name) => { const i = args.indexOf(name); return i === -1 ? null : args[i + 1] === undefined || args[i + 1].startsWith('--') ? true : args[i + 1]; };
const CODEX = typeof flag('--codex') === 'string' ? flag('--codex') : 'codex';
const AS_JSON = args.includes('--json');
const TEST_KEY = 'sk-test-not-a-real-key-0001';

// A Responses stream that Codex accepts: response.created, one finished assistant message, response.completed.
function sse(events) { return events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(''); }
function answer(id, text) {
  const item = { type: 'message', role: 'assistant', id: `msg_${id}`, content: [{ type: 'output_text', text }] };
  return sse([
    { type: 'response.created', response: { id: `resp_${id}` } },
    { type: 'response.output_item.done', output_index: 0, item },
    { type: 'response.completed', response: { id: `resp_${id}`, output: [item], usage: { input_tokens: 10, input_tokens_details: null, output_tokens: 5, output_tokens_details: null, total_tokens: 15 } } },
  ]);
}

function fakeServer(name) {
  const requests = [];
  let n = 0;
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      let body = null;
      try { body = JSON.parse(raw); } catch (_) { /* not JSON */ }
      requests.push({ method: req.method, url: req.url, auth: req.headers.authorization || null, body });
      if (req.method === 'POST' && /\/responses$/.test(req.url)) {
        n += 1;
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
        res.end(answer(`${name}${n}`, `fake answer ${n} from ${name}`));
      } else {
        res.writeHead(404, { 'content-type': 'application/json' });
        res.end('{}');
      }
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ name, server, requests, port: server.address().port, url: `http://127.0.0.1:${server.address().port}` })));
}

function run(cmd, argv, { env, cwd, timeout = 60000 }) {
  return new Promise((resolve) => {
    const child = spawn(cmd, argv, { env, cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    const timer = setTimeout(() => child.kill('SIGKILL'), timeout);
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, out, err }); });
  });
}

function providerFlags(id, label, fake, { catalog, model, key = 'TA_TEST_KEY' }) {
  const f = [
    '-c', `model_provider=${id}`,
    '-c', `model_providers.${id}.name=${label}`,
    '-c', `model_providers.${id}.base_url=${JSON.stringify(fake.url)}`,
    '-c', `model_providers.${id}.env_key=${key}`,
    '-c', `model_providers.${id}.wire_api=responses`,
  ];
  if (catalog) f.push('-c', `model_catalog_json=${JSON.stringify(catalog)}`);
  // The check's own sandbox: no plugin sync (Codex would clone a plugin repository over the network into the temporary CODEX_HOME).
  f.push('--disable', 'plugins', '--disable', 'remote_plugin', '-c', 'model_reasoning_effort=high', '-c', 'web_search=disabled');
  if (model) f.push('-m', model);
  return f;
}

function rollouts(codexHome) {
  const found = [];
  const walk = (dir) => {
    if (!fs.existsSync(dir)) return;
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p); else if (/^rollout-.*\.jsonl$/.test(e.name)) found.push(p);
    }
  };
  walk(path.join(codexHome, 'sessions'));
  return found.sort();
}

function readRollout(file) {
  const rows = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch (_) { return null; } }).filter(Boolean);
  const meta = rows.find((r) => r.type === 'session_meta');
  const turns = rows.filter((r) => r.type === 'turn_context').map((r) => r.payload && r.payload.model);
  return { id: meta && meta.payload && meta.payload.id, provider: meta && meta.payload && meta.payload.model_provider, turns, rows: rows.length };
}

function sentModel(fake) {
  const post = fake.requests.filter((r) => r.method === 'POST');
  return post.map((r) => (r.body && r.body.model) || null);
}

function firstLines(text, n = 3) { return String(text || '').trim().split('\n').slice(-n).join(' | ').slice(0, 300); }

async function main() {
  const version = spawnSync(CODEX, ['--version'], { encoding: 'utf8' });
  if (version.error || version.status !== 0) { console.error(`codex not found (${CODEX}): ${version.error ? version.error.message : version.stderr}`); process.exit(2); }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'check-codex-provider-'));
  const home = path.join(tmp, 'home');
  const codexHome = path.join(tmp, 'codex-home');
  const work = path.join(tmp, 'work');
  for (const d of [home, codexHome, work]) fs.mkdirSync(d, { recursive: true });
  const env = { PATH: process.env.PATH, HOME: home, CODEX_HOME: codexHome, TA_TEST_KEY: TEST_KEY, TA_OFFICIAL_KEY: 'sk-test-official-0002', NO_COLOR: '1', TERM: 'dumb',
    // Codex clones a plugin repository in the background at start; a dead proxy makes that fail at once instead of reaching the network. The fakes are on 127.0.0.1.
    HTTP_PROXY: 'http://127.0.0.1:9', HTTPS_PROXY: 'http://127.0.0.1:9', ALL_PROXY: 'http://127.0.0.1:9', NO_PROXY: '127.0.0.1,localhost', GIT_TERMINAL_PROMPT: '0' };
  const results = [];
  const add = (step, check, value, ok) => results.push({ step, check, value: String(value), ok: ok === undefined || ok === null ? null : !!ok });

  // The catalogs are the product's own (lib/codex-catalog.js), built from the real binary's bundled catalog.
  const { catalogPath } = require('../lib/codex-catalog');
  const catalogs = {};
  for (const backend of ['deepseek', 'glm']) catalogs[backend] = catalogPath(backend, {}, { dir: path.join(tmp, 'catalogs'), codexPath: spawnSync('which', [CODEX], { encoding: 'utf8' }).stdout.trim() || CODEX });
  add('0', 'catalogs built by lib/codex-catalog.js from `codex debug models --bundled`', Object.entries(catalogs).map(([k, v]) => `${k}: ${v ? 'ok' : 'null'}`).join(', '), !!(catalogs.deepseek && catalogs.glm));
  const catalog = catalogs.deepseek;

  const fakeDs = await fakeServer('ds');
  const fakeGlm = await fakeServer('glm');
  const fakeOff = await fakeServer('official');

  // One turn: `codex exec` (or `codex exec resume <id>`) on a provider. `defs` adds the definitions of the OTHER providers the session may have been
  // recorded under (definition only, no model_provider), which is what lets Codex find the session again.
  const providers = {
    deepseek: { id: 'ta-deepseek', label: 'DeepSeek', fake: fakeDs, model: 'deepseek-flash', catalog: catalogs.deepseek },
    glm: { id: 'ta-glm', label: 'GLM', fake: fakeGlm, model: 'glm-5.4', catalog: catalogs.glm },
  };
  const define = (p) => [
    '-c', `model_providers.${p.id}.name=${p.label}`,
    '-c', `model_providers.${p.id}.base_url=${JSON.stringify(p.fake.url)}`,
    '-c', `model_providers.${p.id}.env_key=TA_TEST_KEY`,
    '-c', `model_providers.${p.id}.wire_api=responses`,
  ];
  async function turn({ on, resume, fork, defs, model, modelAsConfig, prompt, sameIdOnFake, extra, noModel, modelOverride }) {
    let flags;
    let fake;
    if (on === 'official') {
      fake = fakeOff;
      flags = ['-c', `openai_base_url=${JSON.stringify(`${fakeOff.url}/v1`)}`, ...(model ? (modelAsConfig ? ['-c', `model=${JSON.stringify(model)}`] : ['-m', model]) : [])];
    } else {
      const p = providers[on];
      fake = p.fake;
      flags = providerFlags(p.id, p.label, p.fake, { catalog: p.catalog, model: noModel ? null : (modelOverride || p.model) });
      if (sameIdOnFake) { fake = sameIdOnFake.fake; flags = providerFlags(sameIdOnFake.id, sameIdOnFake.label, fake, { catalog: providers.glm.catalog, model: sameIdOnFake.model }); }
    }
    if (extra) flags.push(...extra);
    if (defs) for (const p of Object.values(providers)) if (!(on !== 'official' && providers[on] === p)) flags.push(...define(p));
    const before = fake.requests.length;
    const argv = ['exec', ...(resume ? ['resume', resume] : fork ? ['fork', fork] : []), ...flags, '--skip-git-repo-check', prompt];
    const r = await run(CODEX, argv, { env: { ...env, CODEX_API_KEY: 'sk-test-official-0002' }, cwd: work });
    const q = fake.requests.slice(before).filter((x) => x.method === 'POST');
    const input = q[0] && q[0].body ? JSON.stringify(q[0].body.input || []) : '';
    return { code: r.code, err: firstLines(r.err || r.out, 2), url: q[0] && q[0].url, model: q[0] && q[0].body && q[0].body.model, auth: q[0] && q[0].auth, input, n: q.length };
  }
  const describe = (t) => (t.n ? `${t.url}, model ${t.model}` : `no request: ${t.err}`);
  const lastRollout = () => { const f = rollouts(codexHome); return f.length ? readRollout(f[f.length - 1]) : null; };

  // 1. First turn on ta-deepseek (the flags of the plan, 1.2).
  const t1 = await turn({ on: 'deepseek', prompt: 'first message' });
  add('1', 'first turn on ta-deepseek: exit code, request', `${t1.code}; ${describe(t1)}`, t1.code === 0 && t1.url === '/responses');
  add('1', 'Authorization header (from env_key)', t1.auth === `Bearer ${TEST_KEY}` ? 'Bearer <the test key>' : t1.auth, t1.auth === `Bearer ${TEST_KEY}`);
  add('1', 'model sent', t1.model, t1.model === 'deepseek-flash');
  add('1', 'catalog accepted (no warning about the model)', /fallback|unknown model|not found in/i.test(t1.err) ? t1.err : 'no warning', !/fallback|unknown model|not found in/i.test(t1.err));
  const roll1 = lastRollout();
  add('1', 'rollout written, provider recorded', roll1 ? `id ${roll1.id}; model_provider=${roll1.provider}; turn models=${roll1.turns.join(',')}` : 'no rollout', !!roll1);
  const id = roll1 && roll1.id;

  if (id) {
    // 2. Resume on ta-glm WITHOUT the definition of ta-deepseek (the design as written), then WITH it.
    const t2 = await turn({ on: 'glm', resume: id, prompt: 'second message' });
    add('2', 'resume on ta-glm, only ta-glm defined (the plan as written)', t2.n ? `works: ${describe(t2)}` : `REFUSED: ${t2.err}`, t2.n > 0);
    const t3 = await turn({ on: 'glm', resume: id, defs: true, prompt: 'second message' });
    add('2', 'resume on ta-glm, ta-deepseek ALSO defined (definition only)', t3.n ? `works: ${describe(t3)}` : `REFUSED: ${t3.err}`, t3.n > 0);
    if (t3.n) {
      add('2', 'history sent to GLM holds the first message and the DeepSeek answer', `${/first message/.test(t3.input)} / ${/fake answer 1 from ds/.test(t3.input)}`, /first message/.test(t3.input) && /fake answer 1 from ds/.test(t3.input));
      add('2', 'a "previously using a different model" note is sent', /previously using a different model/i.test(t3.input), null);
      const r = lastRollout();
      add('2', 'rollout after the resume: provider, turn models, rows', r ? `${r.provider}; ${r.turns.join(', ')}; ${r.rows} rows; files ${rollouts(codexHome).length}` : '-', r && r.turns.length >= 2);
    }
    // 3. Back on Official (the built-in `openai` provider pointed at a fake with openai_base_url), without and with -m.
    const t4 = await turn({ on: 'official', resume: id, defs: true, prompt: 'third message' });
    add('3', 'back on Official (built-in openai), WITHOUT -m', t4.n ? `works: ${describe(t4)}` : `REFUSED: ${t4.err}`, t4.n > 0);
    const t5 = await turn({ on: 'official', resume: id, defs: true, model: 'gpt-5.5', prompt: 'fourth message' });
    add('3', 'back on Official, WITH -m gpt-5.5', t5.n ? `works: ${describe(t5)}` : `REFUSED: ${t5.err}`, t5.n > 0 && t5.model === 'gpt-5.5');
    add('3', 'without -m the provider model name stays (the plan\'s -m rule is needed)', t4.n ? (/^(deepseek|glm)/i.test(t4.model || '') ? `yes: ${t4.model} is sent to Official` : `no: ${t4.model} was sent`) : '-', null);
    // 3b. A session recorded on Official, resumed on a provider.
    const o1 = await turn({ on: 'official', defs: true, model: 'gpt-5.5', prompt: 'official first' });
    const rolls = rollouts(codexHome);
    const oid = rolls.length ? readRollout(rolls[rolls.length - 1]).id : null;
    add('3b', 'a session started on Official', o1.n ? `${describe(o1)}; id ${oid}` : `no request: ${o1.err}`, o1.n > 0 && oid && oid !== id);
    if (oid && oid !== id) {
      const o2 = await turn({ on: 'deepseek', resume: oid, defs: true, prompt: 'official then deepseek' });
      add('3b', 'that session resumed on ta-deepseek (definitions of both providers)', o2.n ? `works: ${describe(o2)}` : `REFUSED: ${o2.err}`, o2.n > 0);
      const o3 = await turn({ on: 'glm', resume: oid, defs: false, prompt: 'official then glm, no defs' });
      add('3b', 'that session resumed on ta-glm with only ta-glm defined', o3.n ? `works: ${describe(o3)}` : `REFUSED: ${o3.err}`, o3.n > 0);
    }
  }


  // 5. Ways around the refusal. (a) fork: a new thread that copies the history, started under another provider.
  if (id) {
    const before = rollouts(codexHome).length;
    const f1 = await turn({ on: 'glm', fork: id, prompt: 'forked onto glm' });
    add('5a', '`codex exec fork <id>` on ta-glm (history copied into a new thread)', f1.n ? `works: ${describe(f1)}` : `REFUSED: ${f1.err}`, f1.n > 0);
    if (f1.n) {
      add('5a', 'history sent to GLM holds the first message and the DeepSeek answer', `${/first message/.test(f1.input)} / ${/fake answer 1 from ds/.test(f1.input)}`, /first message/.test(f1.input));
      const all = rollouts(codexHome).map(readRollout);
      const forked = all[all.length - 1];
      add('5a', 'new rollout file, its id and provider (the old one is untouched)', `files ${before} -> ${all.length}; new id ${forked.id}; provider ${forked.provider}; old id ${id} provider ${all.find((r) => r.id === id).provider}`, all.length === before + 1 && forked.id !== id);
    }
    const f2 = await turn({ on: 'official', fork: id, model: 'gpt-5.5', prompt: 'forked onto official' });
    add('5a', '`codex exec fork <id>` back on Official (built-in openai), with -m', f2.n ? `works: ${describe(f2)}` : `REFUSED: ${f2.err}`, f2.n > 0);
    const f3 = await turn({ on: 'official', fork: id, model: 'gpt-5.5', modelAsConfig: true, prompt: 'forked onto official, model by -c' });
    add('5a', 'fork back on Official with `-c model=gpt-5.5` instead of -m: model sent', f3.n ? describe(f3) : `REFUSED: ${f3.err}`, f3.n > 0 && f3.model === 'gpt-5.5');
    const f4 = await turn({ on: 'official', fork: id, model: 'gpt-5.5', extra: ['-c', 'model_provider="openai"'], prompt: 'forked onto official, provider named' });
    add('5a', 'fork back on Official with `-c model_provider="openai"` and -m gpt-5.5: model sent', f4.n ? describe(f4) : `REFUSED: ${f4.err}`, f4.n > 0 && f4.model === 'gpt-5.5');
    const f5 = await turn({ on: 'glm', fork: id, noModel: true, prompt: 'forked onto glm without -m' });
    add('5a', 'fork onto ta-glm WITHOUT -m: model sent (does the fork inherit the old model?)', f5.n ? describe(f5) : `REFUSED: ${f5.err}`, null);
    const f6 = await turn({ on: 'glm', fork: id, modelOverride: 'glm-5-turbo', prompt: 'forked onto glm with another -m' });
    add('5a', 'fork onto ta-glm with -m glm-5-turbo: model sent (is -m honored on a fork?)', f6.n ? describe(f6) : `REFUSED: ${f6.err}`, f6.n > 0 && f6.model === 'glm-5-turbo');
    // (b) one provider id for every provider: ta-deepseek pointed at the GLM fake (same id, other base_url, other model).
    const s1 = await turn({ on: 'deepseek', resume: id, sameIdOnFake: { id: 'ta-deepseek', label: 'DeepSeek', fake: fakeGlm, model: 'glm-5.4' }, prompt: 'same id, other base url' });
    add('5b', 'resume under the SAME provider id with another base_url and model', s1.n ? `works: ${describe(s1)}; history ok ${/fake answer 1 from ds/.test(s1.input)}` : `REFUSED: ${s1.err}`, s1.n > 0);
  }

  // 4. The interactive `codex resume <id>` (what T-Agent types) on a pty, ta-glm plus the ta-deepseek definition. Needs python3 for the pty.
  if (id) {
    const before = fakeGlm.requests.length;
    const py = [
      'import os, pty, sys, time, select, signal',
      'argv = sys.argv[1:]',
      'pid, fd = pty.fork()',
      'if pid == 0:',
      '    os.execvpe(argv[0], argv, os.environ)',
      'out = b""',
      'start = time.time(); sent = False; submitted = False; sent_at = 0',
      'while time.time() - start < 40:',
      '    r, _, _ = select.select([fd], [], [], 0.5)',
      '    if r:',
      '        try: d = os.read(fd, 65536)',
      '        except OSError: break',
      '        if not d: break',
      '        out += d',
      '        if b"\\x1b[6n" in d: os.write(fd, b"\\x1b[1;1R")',
      '    if not sent and time.time() - start > 8:',
      '        os.write(fd, b"tui message"); sent = True; sent_at = time.time()',
      '    if sent and time.time() - sent_at > 1 and not submitted:',
      '        os.write(fd, b"\\r"); submitted = True',
      '    if sent and time.time() - sent_at > 10: break',
      'try: os.kill(pid, signal.SIGKILL)',
      'except Exception: pass',
      'sys.stdout.write(out.decode("utf8", "replace")[-6000:])',
    ].join('\n');
    const pyFile = path.join(tmp, 'pty-run.py');
    fs.writeFileSync(pyFile, py);
    for (const [verb, defs] of [['resume', false], ['resume', true], ['fork', false]]) {
      const before2 = fakeGlm.requests.length;
      const flags = ['-c', `projects.${JSON.stringify(work)}.trust_level="trusted"`, ...providerFlags('ta-glm', 'GLM', fakeGlm, { catalog: catalogs.glm, model: 'glm-5.4' }), ...(defs ? define(providers.deepseek) : [])];
      const r = await run('python3', ['-I', pyFile, CODEX, verb, id, ...flags], { env: { ...env, TERM: 'xterm-256color', LINES: '40', COLUMNS: '120' }, cwd: work, timeout: 60000 });
      const q = fakeGlm.requests.slice(before2).filter((x) => x.method === 'POST');
      const screen = r.out.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, ' ').replace(/\s+/g, ' ');
      if (process.env.CHECK_DEBUG) console.error(`--- pty ${verb} defs=${defs}\n${screen.slice(-1500)}\n---`);
      const refused = (screen.match(/.{0,60}(no longer configured|no (saved )?(session|conversation)).{0,60}/i) || [''])[0];
      add('4', `interactive \`codex ${verb} <id>\` on ta-glm${defs ? ' + ta-deepseek defined' : ' only'}: a typed message reaches the fake`, q.length ? `works: ${q[0].url}, model ${q[0].body && q[0].body.model}` : `no request${refused ? '; screen says: ' + refused : '; screen tail: ' + screen.slice(-160)}`, q.length > 0);
    }
    void before;
  }

  for (const f of [fakeDs, fakeGlm, fakeOff]) f.server.close();
  const sample = { codex: version.stdout.trim(), tmp };
  if (AS_JSON) { console.log(JSON.stringify({ sample, results }, null, 2)); } else {
    console.log(`Codex: ${sample.codex}   (temporary HOME and CODEX_HOME in ${tmp})`);
    console.log('');
    console.log('| Step | Check | Result | OK |');
    console.log('|---|---|---|---|');
    for (const r of results) console.log(`| ${r.step} | ${r.check} | ${r.value.replace(/\|/g, '/')} | ${r.ok === null ? '-' : r.ok ? 'yes' : 'NO'} |`);
  }
  if (!AS_JSON) {
    const found = (step, text) => results.find((r) => r.step === step && r.check.includes(text));
    const refused = [found('2', 'only ta-glm defined'), found('3', 'WITHOUT -m'), found('3b', 'resumed on ta-deepseek')].every((r) => r && /REFUSED/.test(r.value));
    const forkOk = found('5a', '`codex exec fork <id>` on ta-glm') && found('5a', '`codex exec fork <id>` on ta-glm').ok;
    console.log('');
    console.log(`Conclusion: resume across providers is ${refused ? 'REFUSED by this Codex (a thread keeps its provider)' : 'not refused in every case: read the table'}; fork onto another provider ${forkOk ? 'WORKS and keeps the history' : 'does not work'}.`);
  }
  // Leave nothing running: a background process of Codex (the plugin clone) that still has the temporary folder in its command line is stopped.
  for (const line of spawnSync('ps', ['-eo', 'pid,command'], { encoding: 'utf8' }).stdout.split('\n')) {
    const m = line.trim().match(/^(\d+)\s+(.*)$/);
    if (m && m[2].includes(tmp) && Number(m[1]) !== process.pid) { try { process.kill(Number(m[1]), 'SIGKILL'); } catch (_) { /* gone */ } }
  }
  fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(results.some((r) => r.ok === false) ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(2); });
