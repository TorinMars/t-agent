// The Codex model catalog builder (lib/codex-catalog.js, "Codex model catalog" in docs/design/agent-backends.md): a fake `codex debug models --bundled` dump,
// no Codex binary and no network.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { catalogPath, resetCache } = require('../lib/codex-catalog');
const { BACKENDS } = require('../lib/agent-backends');

// A dump trimmed to two models; the lower `priority` number is the template. The prompts and tool settings are Codex's own.
const TEMPLATE = {
  slug: 'gpt-test-one', display_name: 'GPT Test One', description: 'OpenAI text', default_reasoning_level: 'low',
  supported_reasoning_levels: [{ effort: 'low', description: 'x' }], shell_type: 'unified_exec', visibility: 'hide', priority: 1,
  upgrade: { model: 'gpt-next' }, availability_nux: { message: 'new' }, supports_search_tool: true, prefer_websockets: true,
  context_window: 500000, max_context_window: 872000, input_modalities: ['text'], apply_patch_tool_type: 'function', support_verbosity: true,
  base_instructions: 'You are Codex, a coding agent. KEEP THESE PROMPTS.', model_messages: { instructions_template: 'KEEP THE TEMPLATE' }, truncation_policy: { mode: 'tokens', limit: 10000 },
};
const OTHER = { ...TEMPLATE, slug: 'gpt-test-two', priority: 7, base_instructions: 'NOT THE TEMPLATE' };
const DUMP = JSON.stringify({ models: [OTHER, TEMPLATE] });

function setup() {
  resetCache();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-catalog-test-'));
  const codexPath = path.join(root, 'codex');
  fs.writeFileSync(codexPath, '#!/bin/sh\n');
  const calls = { n: 0 };
  const run = dump => () => { calls.n += 1; return typeof dump === 'function' ? dump() : dump; };
  const logs = [];
  return { root, dir: path.join(root, 'out'), codexPath, calls, run, logs, log: line => logs.push(line), done: () => fs.rmSync(root, { recursive: true, force: true }) };
}

const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));

test('deepseek: the registry models over the lowest-priority template, prompts kept', t => {
  const s = setup(); t.after(s.done);
  const file = catalogPath('deepseek', {}, { run: s.run(DUMP), dir: s.dir, codexPath: s.codexPath, log: s.log });
  assert.equal(file, path.join(s.dir, 'deepseek.json'));
  const { models } = read(file);
  assert.deepEqual(models.map(m => m.slug), ['deepseek-flash', 'deepseek-v4-pro']);
  const flash = models[0];
  for (const key of Object.keys(BACKENDS.deepseek.codex.models['deepseek-flash'])) assert.deepEqual(flash[key], BACKENDS.deepseek.codex.models['deepseek-flash'][key], key);
  assert.equal(flash.context_window, 1048576);
  assert.equal(flash.supports_search_tool, false);
  assert.equal(flash.prefer_websockets, false);
  assert.equal(flash.visibility, 'list');
  assert.equal(flash.upgrade, null);
  assert.equal(flash.availability_nux, null);
  assert.deepEqual(models[1].input_modalities, ['text']);
  for (const m of models) {
    assert.equal(m.base_instructions, TEMPLATE.base_instructions, 'the template prompts are kept');
    assert.deepEqual(m.model_messages, TEMPLATE.model_messages);
    assert.deepEqual(m.truncation_policy, TEMPLATE.truncation_policy);
  }
  assert.deepEqual(s.logs, []);
});

test('glm: one file per region, the registry models', t => {
  const s = setup(); t.after(s.done);
  const cn = catalogPath('glm', { region: 'cn' }, { run: s.run(DUMP), dir: s.dir, codexPath: s.codexPath, log: s.log });
  const intl = catalogPath('glm', { region: 'intl' }, { run: s.run(DUMP), dir: s.dir, codexPath: s.codexPath, log: s.log });
  const none = catalogPath('glm', {}, { run: s.run(DUMP), dir: s.dir, codexPath: s.codexPath, log: s.log });
  assert.equal(path.basename(cn), 'glm-cn.json');
  assert.equal(path.basename(intl), 'glm-intl.json');
  assert.equal(path.basename(none), 'glm-cn.json', 'the default region');
  assert.deepEqual(read(cn).models.map(m => m.slug), ['glm-5.4', 'glm-5-turbo']);
  assert.deepEqual(read(intl).models[0].input_modalities, ['text', 'image', 'audio']);
  assert.equal(read(intl).models[0].default_reasoning_level, 'max');
});

test('a custom Codex model name gets an entry with the main model overrides', t => {
  const s = setup(); t.after(s.done);
  const file = catalogPath('glm', { codexModel: 'glm-5.1' }, { run: s.run(DUMP), dir: s.dir, codexPath: s.codexPath, log: s.log });
  const { models } = read(file);
  assert.deepEqual(models.map(m => m.slug), ['glm-5.4', 'glm-5-turbo', 'glm-5.1']);
  assert.equal(models[2].context_window, BACKENDS.glm.codex.models['glm-5.4'].context_window);
  assert.equal(models[2].base_instructions, TEMPLATE.base_instructions);
  const again = catalogPath('glm', { codexModel: 'glm-5.4' }, { run: s.run(DUMP), dir: s.dir, codexPath: s.codexPath, log: s.log });
  assert.deepEqual(read(again).models.map(m => m.slug), ['glm-5.4', 'glm-5-turbo'], 'a registry model adds nothing');
});

test('the file is world readable, written atomically, and holds no key', t => {
  const s = setup(); t.after(s.done);
  const config = { apiKey: 'sk-test-CATALOG-SECRET-0001', region: 'cn' };
  const file = catalogPath('glm', config, { run: s.run(DUMP), dir: s.dir, codexPath: s.codexPath, log: s.log });
  assert.equal(fs.statSync(file).mode & 0o777, 0o644);
  assert.deepEqual(fs.readdirSync(s.dir), ['glm-cn.json'], 'no temporary file is left');
  const text = fs.readFileSync(file, 'utf8');
  assert.equal(text.includes(config.apiKey), false);
  assert.equal(/sk-test|api[_-]?key|secret|bearer/i.test(text), false);
  // A second call with the same input leaves the file as it is.
  const before = fs.statSync(file).mtimeMs;
  catalogPath('glm', config, { run: s.run(DUMP), dir: s.dir, codexPath: s.codexPath, log: s.log });
  assert.equal(fs.statSync(file).mtimeMs, before);
});

test('the dump is cached per binary and asked again when the binary changes', t => {
  const s = setup(); t.after(s.done);
  const options = { run: s.run(DUMP), dir: s.dir, codexPath: s.codexPath, log: s.log };
  catalogPath('deepseek', {}, options);
  catalogPath('glm', {}, options);
  catalogPath('deepseek', {}, options);
  assert.equal(s.calls.n, 1, 'one dump for the same binary');
  const later = new Date(Date.now() + 5000);
  fs.utimesSync(s.codexPath, later, later); // an update of Codex changes the mtime
  catalogPath('deepseek', {}, options);
  assert.equal(s.calls.n, 2, 'a new mtime asks again');
  fs.appendFileSync(s.codexPath, '# bigger\n');
  catalogPath('deepseek', {}, options);
  assert.equal(s.calls.n, 3, 'a new size asks again');
});

test('a failing, malformed or empty dump gives null and one log line', t => {
  for (const [name, dump] of [
    ['throws', () => { throw new Error('codex exploded'); }],
    ['not JSON', 'not json at all'],
    ['no models list', '{"nope":1}'],
    ['empty list', '{"models":[]}'],
    ['models without a slug', '{"models":[{"priority":1}]}'],
  ]) {
    const s = setup();
    try {
      const file = catalogPath('deepseek', {}, { run: s.run(dump), dir: s.dir, codexPath: s.codexPath, log: s.log });
      assert.equal(file, null, name);
      assert.equal(s.logs.length, 1, name);
      assert.match(s.logs[0], /deepseek/);
      assert.equal(fs.existsSync(s.dir), false, `${name}: nothing written`);
    } finally { s.done(); }
  }
});

test('a failed dump is not cached, so the next launch can succeed', t => {
  const s = setup(); t.after(s.done);
  let fail = true;
  const run = () => { if (fail) throw new Error('first time fails'); return DUMP; };
  assert.equal(catalogPath('deepseek', {}, { run, dir: s.dir, codexPath: s.codexPath, log: s.log }), null);
  fail = false;
  assert.ok(catalogPath('deepseek', {}, { run, dir: s.dir, codexPath: s.codexPath, log: s.log }));
});

test('an unknown backend or an unwritable folder gives null', t => {
  const s = setup(); t.after(s.done);
  assert.equal(catalogPath('official', {}, { run: s.run(DUMP), dir: s.dir, codexPath: s.codexPath, log: s.log }), null);
  const blocker = path.join(s.root, 'blocker');
  fs.writeFileSync(blocker, 'a file where the folder should be');
  assert.equal(catalogPath('deepseek', {}, { run: s.run(DUMP), dir: path.join(blocker, 'sub'), codexPath: s.codexPath, log: s.log }), null);
  assert.equal(s.logs.length, 2);
});

test('a log function that throws does not break the launch', t => {
  const s = setup(); t.after(s.done);
  assert.equal(catalogPath('deepseek', {}, { run: s.run('x'), dir: s.dir, codexPath: s.codexPath, log: () => { throw new Error('log failed'); } }), null);
});
