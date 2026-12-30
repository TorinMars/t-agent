// The steward's folder (lib/steward-rules.js, docs/design/attention-steward.md): every command its rules and permissions name exists in the help of
// the command line, the settings allow those and nothing wider, and the wrappers keep to the session's own token.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const rules = require('../lib/steward-rules');

const script = name => path.join(__dirname, '..', 'scripts', name);
const helpOf = name => execFileSync(process.execPath, [script(name), 'help'], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: os.tmpdir(), TAGENT_HOME: os.tmpdir() } });

test('every listed command is in the help of its command line', () => {
  const attention = helpOf('t-attention.js');
  const tcli = helpOf('tcli.js');
  const named = new Set([...rules.rulesText().matchAll(/\.\/(t-attention|tcli) ([a-z-]+)/g)].map(match => `./${match[1]} ${match[2]}`));
  for (const command of [...rules.COMMANDS, ...named]) {
    const [program, verb] = command.split(' ');
    if (program === './t-attention') assert.match(attention, new RegExp(`^ {2}(?:[a-z|-]+\\|)?${verb}(?:\\||\\s|$)`, 'm'), command);
    else assert.match(tcli, new RegExp(`\\b${verb}\\b`), command);
  }
  for (const command of named) assert.ok(rules.COMMANDS.includes(command), `${command} is in the rules but asks the person`);
  for (const option of ['--to', '--into', '--tag', '--question', '--option', '--conclusion', '--verified', '--unverified', '--at', '--notes']) assert.ok(attention.includes(option), option);
});

test('the settings allow exactly those commands and reading the folder', () => {
  const settings = JSON.parse(rules.settingsJson());
  assert.deepEqual(Object.keys(settings), ['permissions']);
  assert.equal(settings.permissions.defaultMode, 'default');
  assert.deepEqual(settings.permissions.allow, [...rules.COMMANDS.map(command => `Bash(${command}:*)`), 'Read(./**)']);
  assert.ok(!rules.COMMANDS.some(command => /\b(rm|confirm|done|handled|login|pair|session|engine|system)\b/.test(command)));
  assert.equal(rules.rulesText().split('\n', 1)[0], rules.VERSION_LINE);
});

test('the wrappers need the session and take no other token', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "steward 'wrap-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const echo = path.join(dir, 'echo.js');
  fs.writeFileSync(echo, 'console.log(JSON.stringify(process.argv.slice(2)))');
  const file = path.join(dir, 't-attention');
  fs.writeFileSync(file, rules.wrapper({ node: process.execPath, script: echo, needs: 'TA_ATTENTION_TOKEN' }), { mode: 0o700 });
  const run = (args, env) => spawnSync(file, args, { encoding: 'utf8', env: { PATH: process.env.PATH, ...env } });
  assert.equal(run(['list'], {}).status, 2);
  const given = { TA_ATTENTION_TOKEN: 'x' };
  assert.deepEqual(JSON.parse(run(['add', "a 'b' $c"], given).stdout), ['add', "a 'b' $c"]);
  for (const args of [['list', '--token', 'y'], ['list', '--url=http://x.test'], ['login'], ['pair', 'code']]) assert.equal(run(args, given).status, 2, args.join(' '));
});

test('the header lines of the wake-ups', () => {
  assert.equal(rules.aboutHeader({ id: 7, title: 'say "hi"' }), '[T-Attention: the user asks about task #7 "say \'hi\'". Answer with: t-attention note 7 "<your answer>", and say it here too.]');
  assert.equal(rules.autoHeader(), '[T-Attention: the user gave this to "Auto". File it: decide whose it is and whether it continues an open task.]');
  assert.equal(rules.tidyLine([{ id: 12, kind: 'ask' }, { id: 15, kind: 'report' }]), '[T-Attention: rewrite these tasks into the stored format if their record allows it: #12 (ask), #15 (report).]');
  assert.equal(rules.BRIEF_PROMPT, '[T-Attention: write the daily brief.]');
});

test('a spoken message: its header, the remark in a question about a task, and the part of the rules', () => {
  assert.equal(rules.voiceHeader(), '[T-Attention: the user said this by voice; your answer is read aloud.]');
  assert.equal(rules.aboutHeader({ id: 7, title: 'x' }, { voice: true }), '[T-Attention: the user asks about task #7 "x" by voice; your answer is read aloud. Answer with: t-attention note 7 "<your answer>", and say it here too.]');
  const text = rules.rulesText();
  assert.match(text, /## Spoken messages\n/);
  assert.match(text, /at most three short sentences/);
  assert.match(text.slice(text.indexOf('## Messages from T-Agent')), /the user said this by voice/);
  assert.ok(rules.RULES_VERSION >= 2);
});

test('the limits: other work only when the person asks, never in a wake-up; T-Agent refuses the rest in every mode', () => {
  const rules = require('../lib/steward-rules');
  assert.ok(rules.RULES_VERSION >= 3);
  assert.match(rules.rulesText(), /T-Agent refuses these, whatever the permission mode\./);
  assert.match(rules.rulesText(), /only when the person asks for them in this conversation, and they go by the session's permission mode; never in a wake-up/);
  assert.doesNotMatch(rules.rulesText(), /run anything but the commands above/);
});

test('the steward answers no permission request: no command for it, and the rules say whose it is', () => {
  assert.ok(rules.RULES_VERSION >= 5);
  assert.ok(!rules.COMMANDS.some(command => /\b(allow|leave)\b/.test(command)));
  assert.doesNotMatch(rules.rulesText(), /t-attention (allow|leave)|a session asks for permission/);
  assert.match(rules.rulesText(), /Permission requests of other sessions are the person's alone/);
});
