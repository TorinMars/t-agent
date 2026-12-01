// Browser test of the chat-style agent view: the real router and UI files, with scripted agents behind them.
const { chromium } = require('playwright');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const assert = require('node:assert/strict');
const express = require('express');

const root = path.resolve(__dirname, '..');
const data = fs.mkdtempSync(path.join(os.tmpdir(), 't-agent-chat-browser-'));
process.env.T_AGENT_DATA_DIR = data;
process.env.TASKS_BASE_DIR = path.join(data, 'tasks');
const db = require('../db');
const tasks = require('../services/engine-tasks');
const { createAgentChat } = require('../services/agent-chat');
const { createAgentChatRouter } = require('../routes/agent-chat');

const task = tasks.createTask('owner', { title: 'chat' });
const received = [];
const reviewSeen = [];
const keySeen = [];
const nap = ms => new Promise(resolve => setTimeout(resolve, ms));
const adapter = {
  MODES: { ask: {}, edits: {}, plan: {}, full: {} }, DEFAULT_MODE: 'ask', CAPABILITIES: { models: true, commands: true },
  listCommands: async () => [
    { name: 'clear', description: 'Start a new session with empty context', argumentHint: '' },
    { name: 'compact', description: 'Free up context by summarizing the conversation so far', argumentHint: '[instructions]' },
    { name: 'context', description: 'Show current context usage', argumentHint: '' },
  ],
  listModels: async () => [
    { value: 'sonnet', label: 'Sonnet 5.5', description: 'Everyday tasks', efforts: ['low', 'high'], defaultEffort: '' },
    { value: 'opus', label: 'Opus 5.5', description: 'Hardest tasks', efforts: ['high', 'max'], defaultEffort: '' },
  ],
  loadHistory: async () => [],
  async runTurn({ prompt, ctx, requestPermission, signal, sessionId }) {
    received.push(prompt);
    if (/subagent/.test(prompt.text)) { // a Task call starts a sub-agent: the items it produces carry the call's id as parentToolUseId
      ctx.upsert({ id: 'task1', kind: 'tool', name: 'Task', input: { description: 'Scan the repo' }, output: '', status: 'running' });
      ctx.upsert({ id: 'sub1', kind: 'text', text: 'Inside the sub-agent', parentToolUseId: 'task1' });
      ctx.upsert({ id: 'task1', kind: 'tool', name: 'Task', input: { description: 'Scan the repo' }, output: 'all scanned', status: 'done' });
      ctx.upsert({ id: 'sm1', kind: 'text', text: 'Main agent is back.' });
      return { ok: true };
    }
    if (/^keys/.test(prompt.text)) { // an approval answered with the keys; `keys late` asks a little later (the person may be typing by then)
      if (/late/.test(prompt.text)) await nap(900);
      const answer = await requestPermission({ tool: 'Bash', input: { command: 'rm -rf node_modules && npm ci' }, title: 'Allow Bash?', description: 'rm -rf node_modules && npm ci' });
      keySeen.push(answer);
      ctx.upsert({ id: `key${keySeen.length}`, kind: 'text', text: answer.allow ? 'Allowed.' : 'Denied.' });
      return { ok: true };
    }
    if (/^scrollrun/.test(prompt.text)) { // a long conversation, a request at its end, and more text streaming in after the answer
      for (let i = 0; i < 40; i += 1) ctx.upsert({ id: `line${i}`, kind: 'text', text: `Line ${i + 1} of a long answer.` });
      await requestPermission({ tool: 'Bash', input: { command: 'npm test' }, title: 'Allow Bash?', description: 'npm test' });
      for (let i = 0; i < 8; i += 1) { ctx.upsert({ id: `late${i}`, kind: 'text', text: `Late line ${i + 1}.` }); await nap(80); }
      return { ok: true };
    }
    if (/review/.test(prompt.text)) {
      ctx.upsert({ id: 'r1', kind: 'tool', name: 'Bash', input: { command: 'ls' }, output: 'a', status: 'done' });
      ctx.upsert({ id: 'r2', kind: 'tool', name: 'Bash', input: { command: 'make' }, output: 'boom', status: 'error' });
      const ask = request => requestPermission(request).then(answer => { reviewSeen.push(answer); return answer; });
      await ask({ kind: 'question', tool: 'AskUserQuestion', input: {}, title: 'Claude has a question', questions: [
        { id: '0', header: 'Features', question: 'Which features?', multiSelect: true, isOther: true, options: [{ label: 'Caching', description: 'Keep results' }, { label: 'Telemetry', description: '' }] },
        { id: '1', header: 'Library', question: 'Which library?', multiSelect: false, isOther: true, options: [{ label: 'date-fns', description: 'Small' }, { label: 'dayjs', description: 'Familiar', preview: 'dayjs()' }] },
      ] });
      await ask({ kind: 'plan', tool: 'ExitPlanMode', input: {}, title: 'Review the plan', plan: '# The plan\n\n- first **step**\n\n| a | b |\n|---|---|\n| 1 | 2 |' });
      await ask({ kind: 'plan', tool: 'ExitPlanMode', input: {}, title: 'Review the plan', plan: '# The revised plan' });
      await ask({ tool: 'Edit', input: { file_path: '/work/a.js', old_string: 'const x = 1;\nlog(x);', new_string: 'const x = 2;\nlog(x);' }, title: 'Edit /work/a.js', canRemember: true });
      ctx.upsert({ id: 'rm', kind: 'text', text: 'Reviewed everything.' });
      return { ok: true };
    }
    ctx.setSession('session-abcdef12');
    ctx.setMeta({
      model: 'claude-sonnet-5-5', effort: 'medium', context: { used: 42000, window: 200000 },
      limits: [{ id: '5h', label: '5h', usedPercent: 37.5, resetsAt: Date.now() + 4.2 * 3600000 }, { id: '7d', label: '7d', usedPercent: 20, resetsAt: Date.now() + 3.5 * 24 * 3600000 }],
    });
    if (!sessionId) ctx.upsert({ id: 'init:1', kind: 'init', text: 'Initialized session', details: [['Model', 'claude-sonnet-5-5'], ['Session', 'session-abcdef12']] });
    if (prompt.text === '/clear') { // what Claude Code does: the chat is reset, then the new session is announced
      ctx.resetConversation();
      ctx.upsert({ id: 'reset:1', kind: 'notice', text: 'Started a new session' });
      return { ok: true };
    }
    if (/^suggest/.test(prompt.text)) { // like Claude: the guess at the next message arrives a little after the turn has ended
      ctx.upsert({ id: `s${received.length}`, kind: 'text', text: 'Finished.' });
      setTimeout(() => ctx.suggest('queued: run it'), 150);
      return { ok: true };
    }
    if (/^queued/.test(prompt.text)) { ctx.upsert({ id: 'q1', kind: 'text', text: 'Got the queued message.' }); return { ok: true }; }
    if (/slow/.test(prompt.text)) {
      ctx.upsert({ id: 's1', kind: 'text', text: 'Thinking about it' });
      await new Promise(resolve => signal.addEventListener('abort', resolve));
      return { ok: false, error: '' };
    }
    ctx.upsert({ id: 'th', kind: 'thinking', text: 'plan the answer' });
    ctx.upsert({ id: 'm1', kind: 'text', text: 'Here is **bold**, `code` and a list:\n- one\n- two\n\n```js\nconsole.log(1)\n```\n<img src=x onerror=window.pwned=1>' });
    ctx.upsert({ id: 't1', kind: 'tool', name: 'Bash', input: { command: 'rm -rf build' }, output: '', status: 'running' });
    const answer = await requestPermission({ tool: 'Bash', input: { command: 'rm -rf build' }, title: 'Run rm -rf build', description: 'rm -rf build' });
    ctx.upsert({ id: 't1', kind: 'tool', name: 'Bash', input: { command: 'rm -rf build' }, output: answer.allow ? 'removed' : 'denied', status: answer.allow ? 'done' : 'error' });
    ctx.upsert({ id: 'm2', kind: 'text', text: answer.allow ? 'Done.' : 'Skipped.' });
    return { ok: true };
  },
};
// Codex: asks a question, then for a command (which can be allowed for the session), and takes input while it works.
const codexSeen = { answers: [], approvals: [], steers: [] };
const codexAdapter = {
  MODES: { readonly: {}, write: {}, full: {} }, DEFAULT_MODE: 'write', CAPABILITIES: { steer: true, models: true },
  loadHistory: async () => [],
  async runTurn({ ctx, requestPermission }) {
    let release;
    const steered = new Promise(resolve => { release = resolve; });
    ctx.setControl({ steer: async prompt => { codexSeen.steers.push(prompt.text); release(); } });
    ctx.upsert({ id: 'c1', kind: 'text', text: 'Working on it' });
    codexSeen.answers.push(await requestPermission({ kind: 'question', tool: 'Question', title: 'Codex has a question', input: {},
      questions: [{ id: 'color', header: 'Color', question: 'Which color?', options: [{ label: 'red', description: '' }, { label: 'blue', description: '' }], isOther: true, isSecret: false }] }));
    codexSeen.approvals.push(await requestPermission({ tool: 'Shell', input: { command: 'touch x' }, title: 'Run touch x', description: 'touch x', canRemember: true }));
    await steered;
    return { ok: true };
  },
};
const chat = createAgentChat({ db, adapters: { claude: adapter, codex: codexAdapter } });
const app = express();
app.use(express.json());
app.use('/api/tasks/:id/agent', createAgentChatRouter({ service: chat, authenticate: (req, res, next) => { req.session = { user: { login: 'owner' } }; next(); } }));
app.use(express.static(path.join(root, 'public')));
app.get('/harness', (req, res) => res.type('html').send(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="/css/agent-chat.css"><link rel="stylesheet" href="/css/h5.css"><style>html,body,#host{height:100%;margin:0}</style><div id="host"></div>
<script src="/js/agent-chat.js"></script>
<script src="/js/local-keys.js"></script>
<script src="/js/word-translate.js"></script>
<script>
const call = (method, url, body) => fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
  .then(async r => { const j = await r.json(); if (!r.ok) throw new Error(j.error); return j; });
window.api = { get: u => call('GET', u), post: (u, b) => call('POST', u, b), patch: (u, b) => call('PATCH', u, b), del: u => call('DELETE', u) };
window.base = '/api/tasks/${task.id}/agent';
window.notices = [];
window.closes = 0;
window.titles = [];
window.openChat = async (agent, choice) => { const conversation = await AgentChat.open(window.api, base, agent, choice); window.conversation = conversation; window.view = AgentChat.mount(document.getElementById('host'), { api: window.api, base, conversation, onClose: () => { window.closes++; }, onTitle: title => window.titles.push(title), notify: m => window.notices.push(m) }); return conversation; };
</script>`));
const server = http.createServer(app);

(async () => {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 780 } });
    // A stand-in recognizer that records what the page does to it.
    await page.addInitScript(() => {
      // The page's speech model (voice-input.js) is replaced by a fake with the same attach() contract: a click toggles the recording, the
      // text goes into the textarea it was given (and an input event), and the button gets the class "listening" while it records.
      // No system notifications: the page is hidden when window.away is set; every Notification made and every permission request is counted
      // (both must stay 0), and so is a notification shown through the service worker.
      window.away = false;
      window.notes = [];
      window.permissionAsks = 0;
      window.Notification = class { static permission = 'default'; static requestPermission() { window.permissionAsks += 1; return Promise.resolve('granted'); } constructor(title, options) { this.title = title; this.options = options; window.notes.push(this); } close() {} };
      if (navigator.serviceWorker) {
        const reg = { showNotification: (title, options) => { window.notes.push({ title, options }); return Promise.resolve(); } };
        navigator.serviceWorker.getRegistration = () => Promise.resolve(reg);
      }
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => window.away });
      document.hasFocus = () => !window.away;
      window.voice = { attached: 0, started: 0, stopped: 0, textarea: null, base: '', keep: false, keepCalls: [], keepListeners: new Set() };
      window.SpeechRecognition = class { start() { window.voice.browser = true; } };
      window.VoiceInput = {
        attach({ textarea, button }) {
          window.voice.attached += 1;
          window.voice.textarea = textarea;
          let state = 'idle';
          button.addEventListener('click', () => {
            if (state === 'idle') { state = 'listening'; window.voice.started += 1; window.voice.base = textarea.value; button.classList.add('listening'); }
            else { state = 'idle'; window.voice.stopped += 1; button.classList.remove('listening'); }
          });
          // finish(): what the send button calls while recording; the recording ends and the last words arrive a moment later.
          const finish = async () => { if (state === 'idle') return; state = 'idle'; window.voice.stopped += 1; button.classList.remove('listening'); await new Promise(resolve => setTimeout(resolve, 50)); window.VoiceInput.say(window.voice.said + ' now'); };
          return { finish, stop() { return finish(); }, cancel() { state = 'idle'; button.classList.remove('listening'); }, get state() { return state; } };
        },
        // Keeping the microphone ready (a setting of the device, kept by the real voice-input.js): the chat options have a switch for it.
        canKeepWarm: () => true,
        get keepWarm() { return window.voice.keep; },
        setKeepWarm(on) { window.voice.keep = Boolean(on); window.voice.keepCalls.push(Boolean(on)); for (const listener of window.voice.keepListeners) listener(); },
        onKeepWarm(listener) { window.voice.keepListeners.add(listener); return () => window.voice.keepListeners.delete(listener); },
        say(text) { window.voice.said = text.replace(/ now$/, ''); const box = window.voice.textarea; box.value = window.voice.base + text; box.dispatchEvent(new Event('input', { bubbles: true })); },
      };
    });
    page.on('pageerror', error => { throw error; });
    await page.goto(`${origin}/harness`);
    await page.evaluate(() => openChat('claude', null));
    await page.waitForSelector('.agent-chat');
    // With the page's own styles (h5.css) the composer's textarea stays part of the box: no background, no border of its own.
    assert.deepEqual(await page.locator('.ac-input').evaluate(node => { const style = getComputedStyle(node); return [style.backgroundColor, style.borderTopWidth]; }), ['rgba(0, 0, 0, 0)', '0px']);
    assert.equal(await page.locator('.ac-badge').textContent(), '✳');
    await page.click('.ac-mode-label');
    assert.deepEqual(await page.locator('.ac-mode-item .ac-picker-name').allTextContents(), ['Ask before changes', 'Accept edits', 'Plan only', 'Full access (no prompts)'], 'the access levels are listed like the models');
    assert.equal(await page.locator('.ac-mode-item[aria-checked="true"]').getAttribute('data-mode'), 'ask');
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('.ac-mode-picker').count(), 0);

    // A turn: the answer streams in, the tool waits for approval, and the page never runs markup the agent wrote.
    await page.fill('.ac-input', 'clean the build');
    await page.click('.ac-send');
    await page.waitForSelector('.ac-request');
    assert.equal(await page.locator('.ac-user .ac-bubble').textContent(), 'clean the build');
    // The line under the person's message: time, copy and new chat (no fork: this fake agent does not offer it).
    assert.equal(await page.locator('.ac-user .ac-msg-foot .ac-msg-time').count(), 1, 'the send time is under the message');
    assert.deepEqual(await page.locator('.ac-user .ac-msg-btn').evaluateAll(buttons => buttons.map(button => button.getAttribute('aria-label'))), ['Copy', 'New chat']);
    assert.equal(await page.locator('.ac-request-title').textContent(), 'Run rm -rf build');
    assert.equal(await page.locator('.ac-stop').isVisible(), true, 'Stop is there while the turn runs');
    assert.equal(await page.locator('.ac-send').count(), 0, 'and Send only when there is something to send');
    // The turn shows how long it has run, the session start folds away, and the model is next to the composer.
    // A request waits for the person: the footer says so in the notice colour, in the timer's place, and Stop stays beside it.
    assert.equal((await page.locator('.ac-run.ac-waiting').textContent()).trim(), 'Waiting for you');
    assert.equal(await page.locator('.ac-run.ac-waiting').evaluate(node => getComputedStyle(node).backgroundColor), 'rgb(21, 101, 192)', 'the notice colour (blue 800)');
    assert.equal(await page.locator('.ac-elapsed').count(), 0, 'no running timer while a request waits');
    assert.equal(await page.locator('.ac-stop-beside').getAttribute('aria-label'), 'Stop');
    assert.equal(await page.locator('.ac-init summary').textContent(), 'Initialized session');
    assert.equal(await page.locator('.ac-init').evaluate(node => node.open), false);
    await page.locator('.ac-init summary').click();
    assert.deepEqual(await page.locator('.ac-init-body dt').allTextContents(), ['Model', 'Session']);
    assert.equal(await page.locator('.ac-model').getAttribute('title'), 'Sonnet 5.5 Medium', 'the model name and the effort are in the title');
    assert.deepEqual([await page.locator('.ac-model-name').textContent(), await page.locator('.ac-model-effort').textContent()], ['Sonnet 5.5', 'Medium'], 'the footer shows the model name and the effort');
    const centers = await page.evaluate(() => ['.ac-options-button', '.ac-mode-label', '.ac-model'].map(selector => { const box = document.querySelector(selector).getBoundingClientRect(); return box.top + box.height / 2; }));
    assert.ok(Math.max(...centers) - Math.min(...centers) < 1, `the footer controls share one center line: ${centers}`);
    // Phone page (inside .h5-agent): the model name sits on top of the effort in the same button, and neither overflows it.
    const stacked = await page.evaluate(() => {
      document.body.classList.add('h5-agent');
      const box = selector => document.querySelector(selector).getBoundingClientRect();
      const result = { button: box('.ac-model'), name: box('.ac-model-name'), effort: box('.ac-model-effort'), count: document.querySelectorAll('.ac-model').length };
      document.body.classList.remove('h5-agent');
      return result;
    });
    assert.equal(stacked.count, 1, 'one button holds both');
    assert.ok(stacked.effort.top >= stacked.name.bottom - 0.5, 'the effort is below the model name');
    assert.ok(stacked.name.top >= stacked.button.top - 0.5 && stacked.effort.bottom <= stacked.button.bottom + 0.5, 'both lines stay inside the button');
    // Focus in the input: two rows, the input on a full row and the buttons under it; without focus, one row.
    await page.evaluate(() => document.activeElement && document.activeElement.blur());
    const rows = () => page.evaluate(() => { const input = document.querySelector('.ac-input').getBoundingClientRect(); const box = document.querySelector('.ac-box').getBoundingClientRect(); const attach = document.querySelector('.ac-attach').getBoundingClientRect(); return { full: input.width > box.width - 24, below: attach.top >= input.bottom - 1 }; });
    assert.deepEqual(await rows(), { full: false, below: false }, 'one row while the input has no focus');
    await page.focus('.ac-input');
    assert.deepEqual(await rows(), { full: true, below: true }, 'two rows while the input has focus');
    await page.evaluate(() => document.activeElement.blur());
    // The context window is the first bar of the usage unit: how much of it is used; its numbers are in the floating window.
    assert.equal(await page.locator('.ac-limits .ac-context .ac-bar i').evaluate(node => node.style.height), '21%');
    assert.equal(await page.locator('.ac-context').count(), 1, 'there is no separate context ring');
    // The plan usage is one small unit of upright bars (usage left and time left per window); its numbers are in a floating window.
    assert.equal(await page.locator('.ac-limits').count(), 1, 'one unit');
    assert.equal(await page.locator('.ac-limits .ac-bar').count(), 5, 'the context bar and two bars per window');
    assert.equal(await page.locator('.ac-limits .ac-bar-usage i').first().evaluate(node => node.style.height), '63%', '62.5% of the 5h usage is left');
    assert.equal(await page.locator('.ac-limits').getAttribute('title'), 'Context: 21% used (42k of 200k tokens)  5h: 62.5% · 4.2h  7d: 80% · 3.5d');
    assert.equal(await page.locator('.ac-limits-pop').count(), 0, 'the numbers are hidden until the unit is clicked');
    await page.click('.ac-limits');
    assert.deepEqual(await page.locator('.ac-limit-line').allTextContents(), ['Context: 21% used (42k of 200k tokens)', '5h limit: 62.5% left, resets in 4.2h', '7d limit: 80% left, resets in 3.5d']);
    // The button in the floating window asks the server to read the usage again; it stays shown and usable afterwards.
    const [refreshRequest] = await Promise.all([page.waitForRequest(request => request.method() === 'POST' && request.url().endsWith('/limits/refresh')), page.click('.ac-limits-refresh')]);
    assert.ok(refreshRequest, 'the button asks for a fresh reading');
    await page.waitForFunction(() => !document.querySelector('.ac-limits-refresh').disabled);
    assert.deepEqual(await page.locator('.ac-limit-line').allTextContents(), ['Context: 21% used (42k of 200k tokens)', '5h limit: 62.5% left, resets in 4.2h', '7d limit: 80% left, resets in 3.5d']);
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('.ac-limits-pop').count(), 0, 'Escape closes the floating window');
    // The composer icons keep a real size (they were specks on an iPhone).
    for (const selector of ['.ac-attach svg', '.ac-mic svg']) {
      const box = await page.locator(selector).first().boundingBox();
      assert.deepEqual([box.width, box.height], [18, 18], `${selector} is 18px`);
    }
    // One row of icons under the input box: options and access level on the left, the usage unit at the right edge.
    assert.equal(await page.locator('.ac-meta').count(), 0, 'no separate row for the options and the usage');
    const [composerBox, footBox, optionsBox, modeBox, limitsBox] = await Promise.all([page.locator('.ac-composer').boundingBox(), page.locator('.ac-foot').boundingBox(), page.locator('.ac-options-button').boundingBox(), page.locator('.ac-mode-label').boundingBox(), page.locator('.ac-limits').boundingBox()]);
    assert.ok(footBox.y >= composerBox.y + composerBox.height - 1, 'the row is below the input box');
    assert.ok(optionsBox.x + optionsBox.width <= modeBox.x + 1 && modeBox.x + modeBox.width <= limitsBox.x, 'options, access level, then the usage, left to right');
    for (const box of [optionsBox, modeBox, limitsBox]) assert.ok(box.y >= footBox.y - 1 && box.y + box.height <= footBox.y + footBox.height + 1, 'all in the same row');
    assert.ok(footBox.height <= 46, 'the row is low');
    assert.equal(await page.locator('.ac-context').getAttribute('class'), 'ac-limit ac-context');
    assert.match(await page.locator('.ac-mode-label').getAttribute('aria-label'), /Ask before changes/);
    assert.equal(await page.locator('.ac-text strong').textContent(), 'bold');
    assert.deepEqual(await page.locator('.ac-text li').allTextContents(), ['one', 'two']);
    assert.equal(await page.locator('.ac-text pre code').textContent(), 'console.log(1)');
    assert.equal(await page.locator('.ac-text img').count(), 0, 'agent text is never parsed as HTML');
    assert.equal(await page.evaluate(() => window.pwned), undefined);
    assert.equal(await page.locator('.ac-tool.running').count(), 1);
    assert.equal(await page.locator('.ac-toolgroup > summary').textContent(), '1 running · 0 finished', 'while a call runs the line only counts them');
    assert.equal(await page.locator('.ac-toolgroup > summary .ac-step-icon.running').count(), 1);
    await page.click('.ac-allow');
    await page.waitForSelector('.ac-tool.done', { state: 'attached' });
    await page.waitForSelector('.ac-stop', { state: 'detached' });
    // A finished turn breathes green ("Done") until the person touches the page; then the button reads "Ready".
    assert.deepEqual([await page.locator('.ac-run.done').count(), (await page.locator('.ac-run').textContent()).trim()], [1, 'Done']);
    await page.mouse.click(5, 5);
    await page.waitForSelector('.ac-run:not(.done)');
    assert.equal((await page.locator('.ac-run').textContent()).trim(), 'Ready');
    assert.equal(await page.locator('.ac-request').count(), 0);
    assert.equal(await page.locator('.ac-toolgroup > summary').textContent(), 'Ran 1 command', 'the calls of a turn are one folded line');
    assert.equal(await page.locator('.ac-steps').isVisible(), false);
    await page.locator('.ac-toolgroup > summary').click();
    assert.equal(await page.locator('.ac-steps .ac-step-icon.done').count(), 1);
    await page.locator('.ac-tool summary').click();
    assert.equal(await page.locator('.ac-tool-output').textContent(), 'removed');
    assert.equal(await page.locator('.ac-text').last().textContent(), 'Done.');
    assert.equal(await page.locator('.ac-title').textContent(), 'clean the build', 'the first prompt names the chat');

    // Stop interrupts a long turn; the access level and attachments reach the server.
    await page.fill('.ac-input', 'slow task');
    await page.keyboard.press('Enter');
    await page.waitForSelector('.ac-stop:visible');
    // Claude cannot take input mid-turn, so Enter and Ctrl+Enter both queue a message; it waits, and goes out when the turn ends or is stopped.
    assert.match(await page.locator('.ac-input').getAttribute('placeholder'), /to queue for later/);
    await page.fill('.ac-input', 'queued one');
    await page.keyboard.press('Control+Enter');
    await page.fill('.ac-input', 'queued two');
    await page.keyboard.press('Enter');
    assert.deepEqual(await page.locator('.ac-queued > span:first-child').allTextContents(), ['queued one', 'queued two']);
    assert.equal(await page.locator('.ac-input').inputValue(), '');
    await page.getByLabel('Remove from the queue').nth(1).click();
    assert.deepEqual(await page.locator('.ac-queued > span:first-child').allTextContents(), ['queued one']);
    // A queued message can be edited: the pencil turns it into an input, Enter keeps the change and Escape drops it.
    await page.getByLabel('Edit the queued message').click();
    await page.locator('.ac-queued-input').fill('thrown away');
    await page.keyboard.press('Escape');
    assert.deepEqual(await page.locator('.ac-queued > span:first-child').allTextContents(), ['queued one'], 'Escape keeps the old text');
    await page.getByLabel('Edit the queued message').click();
    await page.locator('.ac-queued-input').fill('queued edited');
    await page.keyboard.press('Enter');
    assert.deepEqual(await page.locator('.ac-queued > span:first-child').allTextContents(), ['queued edited']);
    assert.equal(await page.locator('.ac-queued .ac-chip-force').count(), 1, 'the agent cannot take input mid-turn, so the send button stops it first');
    // The queue is kept with the chat: after a refresh the chat is opened again with the same queue, and the turn is still running.
    await page.waitForFunction(() => api.get(`${base}/conversations/${conversation.id}`).then(snapshot => snapshot.queue.length === 1));
    const reopened = await page.evaluate(() => conversation);
    await page.goto(`${origin}/harness`);
    await page.evaluate(row => openChat('claude', { conversation: row }), reopened);
    await page.waitForSelector('.ac-queued');
    assert.deepEqual(await page.locator('.ac-queued > span:first-child').allTextContents(), ['queued edited'], 'the queue, with the edit, is still there after a refresh');
    await page.waitForSelector('.ac-stop:visible');
    await page.click('.ac-stop');
    await page.waitForSelector('.ac-notice');
    assert.equal(await page.locator('.ac-notice').textContent(), 'Stopped');
    await page.waitForFunction(() => document.querySelectorAll('.ac-user').length === 3 && !document.querySelector('.ac-queued'));
    assert.equal(received.at(-1).text, 'queued edited', 'Stop goes on with the queue: the next message is sent');
    await page.waitForSelector('.ac-stop', { state: 'detached' });
    // Force send: the running turn is stopped and the chosen message goes out at once, ahead of the one queued before it.
    await page.fill('.ac-input', 'slow again');
    await page.keyboard.press('Enter');
    await page.waitForSelector('.ac-stop:visible');
    await page.fill('.ac-input', 'queued first');
    await page.keyboard.press('Enter');
    await page.fill('.ac-input', 'queued second');
    await page.keyboard.press('Enter');
    await page.locator('.ac-queued', { hasText: 'queued second' }).locator('.ac-chip-force').click();
    // The forced message's turn ends normally, so the queue goes on with the one that was queued first.
    for (let i = 0; i < 100 && received.at(-1).text !== 'queued first'; i += 1) await page.waitForTimeout(50);
    assert.deepEqual(received.slice(-2).map(prompt => prompt.text), ['queued second', 'queued first'], 'the chosen message went first');
    await page.waitForFunction(() => !document.querySelector('.ac-queued') && !document.querySelector('.ac-stop'));
    // The Client sends the queue itself: with the chat closed in the page (no event stream is open), the queued message still goes out when the turn is
    // stopped, and a page that opens the chat afterwards finds it done.
    await page.fill('.ac-input', 'slow background');
    await page.locator('.ac-input').press('Enter');
    await page.waitForSelector('.ac-stop:visible');
    await page.fill('.ac-input', 'queued while away');
    await page.locator('.ac-input').press('Enter');
    await page.waitForSelector('.ac-queued');
    const away = await page.evaluate(() => window.conversation);
    await page.evaluate(() => { view.destroy(); });
    await page.evaluate(() => api.post(`${base}/conversations/${window.conversation.id}/interrupt`, {}));
    for (let i = 0; i < 100 && received.at(-1).text !== 'queued while away'; i += 1) await page.waitForTimeout(50);
    assert.equal(received.at(-1).text, 'queued while away', 'the message went out with no page showing the chat');
    await page.evaluate(row => openChat('claude', { conversation: row }), away);
    await page.waitForFunction(() => document.body.textContent.includes('Got the queued message.') && !document.querySelector('.ac-stop'));
    assert.equal(await page.locator('.ac-queued').count(), 0, 'and the queue is empty when the chat is opened again');
    // The expanded input box: Enter is a new line there, and only the send button sends (no key does). Collapsed, Enter sends again.
    const input = page.locator('.ac-input');
    await page.fill('.ac-input', 'queued one');
    const smallHeight = (await input.boundingBox()).height;
    assert.equal(await page.getByLabel('Expand the input box').getAttribute('aria-pressed'), 'false');
    await page.getByLabel('Expand the input box').click();
    assert.equal(await page.getByLabel('Collapse the input box').getAttribute('aria-pressed'), 'true');
    assert.match(await input.getAttribute('placeholder'), /new line; use the send button/);
    assert.ok((await input.boundingBox()).height >= smallHeight + 60, 'the box is taller');
    const sentBefore = received.length;
    await input.press('End');
    await page.keyboard.press('Enter');
    await page.keyboard.type('two');
    assert.equal(await input.inputValue(), 'queued one\ntwo', 'Enter is a new line');
    await page.keyboard.press('Control+Enter');
    await page.keyboard.press('Meta+Enter');
    await page.waitForTimeout(300);
    assert.equal(received.length, sentBefore, 'no key sends from the expanded box');
    await page.click('.ac-send');
    for (let i = 0; i < 100 && received.length === sentBefore; i += 1) await page.waitForTimeout(50);
    assert.equal(received.at(-1).text, 'queued one\ntwo', 'the button sends, line break and all');
    await page.waitForSelector('.ac-stop', { state: 'detached' });
    assert.equal(await page.evaluate(() => notes.length), 0, 'no notification while the person is looking at the chat, nor for the turns that were stopped');
    await page.getByLabel('Collapse the input box').click();
    assert.equal(await page.getByLabel('Expand the input box').getAttribute('aria-pressed'), 'false');
    // The Enter that picks an IME candidate must not send: WebKit reports it with isComposing already false and keyCode 229.
    await page.fill('.ac-input', 'nihao');
    const sentBeforeIme = received.length;
    await page.evaluate(() => {
      const box = document.querySelector('.ac-input');
      box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 229, isComposing: false, bubbles: true, cancelable: true }));
      box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, isComposing: true, bubbles: true, cancelable: true }));
    });
    await page.waitForTimeout(300);
    assert.equal(received.length, sentBeforeIme, 'an IME Enter does not send');
    assert.equal(await input.inputValue(), 'nihao', 'and the text stays');
    await page.evaluate(() => { window.away = true; }); // the next turn ends while the app page is hidden
    await page.fill('.ac-input', 'queued plain');
    await page.keyboard.press('Enter');
    for (let i = 0; i < 100 && received.at(-1).text !== 'queued plain'; i += 1) await page.waitForTimeout(50);
    assert.equal(received.at(-1).text, 'queued plain', 'collapsed, Enter sends');
    await page.waitForSelector('.ac-stop', { state: 'detached' });
    // A turn that ends while the page is hidden makes no system notification either.
    await page.waitForTimeout(300);
    assert.deepEqual(await page.evaluate(() => [notes.length, permissionAsks]), [0, 0], 'no Notification is made and the permission is never asked for');
    await page.evaluate(() => { window.away = false; });
    await page.click('.ac-mode-label');
    await page.click('.ac-mode-item[data-mode="edits"]');
    await page.waitForFunction(() => document.querySelector('.ac-mode-holder').classList.contains('ac-mode-edits'));
    await page.setInputFiles('.agent-chat input[type=file]', [
      { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('remember this') },
      { name: 'pic.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgo=', 'base64') },
      { name: 'tool.exe', mimeType: 'application/octet-stream', buffer: Buffer.alloc(300 * 1024) },
    ]);
    await page.waitForSelector('.ac-attachments .ac-chip');
    assert.deepEqual(await page.locator('.ac-attachments .ac-chip span:first-child').allTextContents(), ['notes.txt', 'pic.png']);
    assert.ok((await page.evaluate(() => notices)).some(message => /tool\.exe is too large/.test(message)));
    // An image pasted while the focus is in the message list (not in the input box) is attached too, and so is one that only the clipboard items list.
    const pasteImage = (selector, viaItems) => page.evaluate(({ selector, viaItems }) => {
      const bytes = Uint8Array.from(atob('iVBORw0KGgo='), char => char.charCodeAt(0));
      const file = new File([bytes], 'shot.png', { type: 'image/png' });
      const data = new DataTransfer();
      data.items.add(file);
      const event = new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true });
      if (viaItems) Object.defineProperty(event.clipboardData, 'files', { value: [] });
      document.querySelector(selector).dispatchEvent(event);
      return event.defaultPrevented;
    }, { selector, viaItems });
    assert.equal(await pasteImage('.ac-messages', false), true, 'a paste outside the input box is taken');
    assert.equal(await pasteImage('.ac-input', true), true, 'a paste whose files list is empty is read from the items');
    await page.waitForFunction(() => document.querySelectorAll('.ac-attachments .ac-chip').length === 4);
    await page.locator('.ac-attachments .ac-chip').nth(3).locator('.ac-chip-remove').click();
    await page.locator('.ac-attachments .ac-chip').nth(2).locator('.ac-chip-remove').click();
    assert.equal(await page.locator('.ac-attachments .ac-chip').count(), 2);
    await page.fill('.ac-input', 'use these');
    await page.click('.ac-send');
    await page.waitForFunction(() => document.querySelectorAll('.ac-user').length === 11);
    assert.equal(received.at(-1).images.length, 1);
    assert.match(received.at(-1).text, /Attached file notes\.txt:[\s\S]*remember this/);
    // The page clears them when the request returns, which can be after the message arrived over the event stream.
    await page.waitForSelector('.ac-attachments .ac-chip', { state: 'detached' });
    assert.equal(await page.locator('.ac-attachments .ac-chip').count(), 0, 'attachments are cleared after sending');

    // The title opens a menu: rename the chat or close it.
    await page.click('.ac-title-button');
    assert.deepEqual(await page.locator('.ac-menu button').allTextContents(), ['Rename…', 'Close chat']);
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('.ac-menu').count(), 0);
    for (const name of ['Renamed chat', 'clean the build']) {
      page.once('dialog', dialog => dialog.accept(name));
      await page.click('.ac-title-button');
      await page.getByRole('menuitem', { name: 'Rename…' }).click();
      await page.waitForFunction(expected => document.querySelector('.ac-title').textContent === expected, name);
    }
    assert.deepEqual((await page.evaluate(() => window.titles)).slice(-2), ['Renamed chat', 'clean the build'], 'the page that holds the chat is told each new title');

    // The model and effort in the footer open a list of both; a choice is saved for the next messages.
    await page.click('.ac-picker-button');
    await page.waitForSelector('.ac-picker-item');
    assert.deepEqual(await page.locator('.ac-picker-name').allTextContents(), ['Default', 'Sonnet 5.5', 'Opus 5.5']);
    assert.equal(await page.locator('.ac-picker-item[aria-checked="true"] .ac-picker-name').textContent(), 'Default');
    assert.deepEqual(await page.locator('.ac-picker-effort').allTextContents(), ['Default', 'Low', 'High', 'Max']);
    // The footer label follows the server's `meta` event and the ticks in the list follow the PATCH answer; either can arrive first, so wait for both.
    const pickerShows = (title, model, effort) => page.waitForFunction(([title, model, effort]) => {
      const text = selector => { const node = document.querySelector(selector); return node && node.textContent; };
      return document.querySelector('.ac-picker-button').title === title && text('.ac-picker-item[aria-checked="true"] .ac-picker-name') === model
        && text('.ac-picker-effort[aria-checked="true"]') === effort;
    }, [title, model, effort]);
    await page.locator('.ac-picker-item', { hasText: 'Opus 5.5' }).click();
    await pickerShows('Opus', 'Opus 5.5', 'Default');
    assert.deepEqual(await page.locator('.ac-picker-effort').allTextContents(), ['Default', 'High', 'Max'], 'only the efforts of the chosen model');
    await page.locator('.ac-picker-effort', { hasText: 'Max' }).click();
    await pickerShows('Opus Max', 'Opus 5.5', 'Max');
    let row = await page.evaluate(async () => (await api.get(`${base}/conversations`))[0]);
    assert.deepEqual([row.model, row.effort], ['opus', 'max'], 'the choice is saved on the server');
    await page.locator('.ac-picker-item', { hasText: 'Sonnet 5.5' }).click();
    await page.waitForFunction(() => document.querySelector('.ac-picker-button').title === 'Sonnet');
    row = await page.evaluate(async () => (await api.get(`${base}/conversations`))[0]);
    assert.deepEqual([row.model, row.effort], ['sonnet', undefined], 'an effort the new model does not offer is cleared');
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('.ac-picker').count(), 0);
    await page.click('.ac-picker-button');
    await page.locator('.ac-messages').click({ position: { x: 5, y: 5 } });
    assert.equal(await page.locator('.ac-picker').count(), 0, 'a click elsewhere closes it');

    // Reopening the conversation shows what was said, and closing calls the host.
    const state = await page.evaluate(async () => (await api.get(`${base}/conversations`))[0]);
    assert.equal(state.session_id, 'session-abcdef12');
    await page.evaluate(() => view.destroy());
    await page.evaluate(async id => { const conversation = (await api.get(`${base}/conversations`)).find(row => row.id === id); window.view = AgentChat.mount(document.getElementById('host'), { api, base, conversation, onClose: () => { window.closes++; }, notify: () => {} }); }, state.id);
    await page.waitForSelector('.ac-text');
    assert.equal(await page.locator('.ac-user').count(), 11);
    await page.click('.ac-back');
    assert.equal(await page.evaluate(() => closes), 1);

    // The choices list the task's conversations first.
    const choices = await page.evaluate(() => AgentChat.choices(api, base, 'claude'));
    assert.equal(choices.length, 1);
    assert.equal(choices[0].conversation.title, 'clean the build');
    // Codex: a question with an "Other…" answer, "Allow for this session", and input sent while the turn runs.
    // Slash commands: "/" at the start of a message opens a menu of the commands; the arrows, Tab and Enter choose; /clear starts the chat again.
    await page.evaluate(() => { view.destroy(); return openChat('claude', null); });
    await page.waitForSelector('.ac-input');
    const menuNames = () => page.locator('.ac-command-name').allTextContents();
    await page.fill('.ac-input', '/');
    await page.waitForSelector('.ac-command');
    assert.deepEqual(await menuNames(), ['/clear', '/compact [instructions]', '/context'], 'every command, with its argument hint');
    assert.match(await page.locator('.ac-command-desc').first().textContent(), /new session/);
    await page.fill('.ac-input', '/co');
    assert.deepEqual(await menuNames(), ['/compact [instructions]', '/context'], 'what matches');
    await page.keyboard.press('ArrowDown');
    assert.equal(await page.locator('.ac-command.active .ac-command-name').textContent(), '/context');
    await page.keyboard.press('Tab');
    assert.equal(await page.inputValue('.ac-input'), '/context ', 'Tab takes the highlighted command');
    assert.equal(await page.locator('.ac-commands').count(), 0, 'the menu closes once the name is there');
    await page.fill('.ac-input', '/c');
    await page.waitForSelector('.ac-command');
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('.ac-commands').count(), 0, 'Escape closes the menu');
    assert.equal(await page.inputValue('.ac-input'), '/c', 'and leaves the text');
    await page.fill('.ac-input', '/cl');
    const receivedBeforeMenu = received.length;
    await page.keyboard.press('Enter');
    assert.equal(await page.inputValue('.ac-input'), '/clear ', 'Enter takes the highlighted command first');
    assert.equal(received.length, receivedBeforeMenu, 'it does not send yet');
    await page.fill('.ac-input', '/');
    await page.locator('.ac-command', { hasText: '/compact' }).click();
    assert.equal(await page.inputValue('.ac-input'), '/compact ', 'a click takes it too');
    await page.fill('.ac-input', 'queued hi');
    await page.keyboard.press('Enter');
    await page.waitForSelector('.ac-user');
    await page.waitForSelector('.ac-stop', { state: 'detached' });
    await page.fill('.ac-input', '/clear');
    assert.equal(await page.locator('.ac-command').count(), 1, 'the command typed in full is still listed');
    await page.keyboard.press('Enter'); // typed in full: Enter sends it
    await page.waitForFunction(() => !document.querySelector('.ac-user') && document.querySelector('.ac-notice') && document.querySelector('.ac-notice').textContent === 'Started a new session');
    assert.equal(await page.locator('.ac-user').count(), 0, 'what was said before is gone');
    await page.evaluate(() => { view.destroy(); return openChat('codex', null); });
    await page.waitForSelector('.ac-input');
    await page.fill('.ac-input', '/cl');
    await page.waitForSelector('.ac-commands-note');
    assert.match(await page.locator('.ac-commands-note').textContent(), /not available in Codex chats/, 'Codex has no slash commands: the person is told, not given a menu');
    assert.equal(await page.locator('.ac-command').count(), 0);
    await page.fill('.ac-input', '/usr/bin is missing');
    assert.equal(await page.locator('.ac-commands').count(), 0, 'a path is not a command');
    await page.fill('.ac-input', '');
    assert.equal(await page.locator('.ac-badge svg.agent-logo path').count(), 1, 'Codex shows the OpenAI logo');
    await page.click('.ac-mode-label');
    assert.deepEqual(await page.locator('.ac-mode-item .ac-picker-name').allTextContents(), ['Read-only', 'Workspace write', 'Full access']);
    await page.keyboard.press('Escape');
    assert.deepEqual([await page.locator('.ac-model').getAttribute('title'), await page.locator('.ac-context').count(), await page.locator('.ac-limit').count()], ['Model', 0, 0], 'a choosable model shows its name only once it is known; no ring or limits until reported');
    await page.fill('.ac-input', 'start');
    await page.click('.ac-send');
    await page.waitForSelector('.ac-question');
    assert.equal(await page.locator('.ac-request-title').textContent(), 'Codex has a question');
    assert.deepEqual(await page.locator('.ac-option-label').allTextContents(), ['red', 'blue', 'Other…']);
    await page.locator('.ac-option', { hasText: 'Other' }).click();
    await page.fill('.ac-option input.ac-question-input', 'green');
    await page.click('.ac-request .ac-allow');
    await page.waitForFunction(() => document.querySelector('.ac-request-title') && document.querySelector('.ac-request-title').textContent === 'Run touch x');
    assert.deepEqual(codexSeen.answers.map(answer => [answer.allow, answer.answers]), [[true, { color: 'green' }]]);
    assert.deepEqual(await page.locator('.ac-request-actions button').allTextContents(), ['DenyEsc', 'Allow for this session', 'AllowEnter']);
    assert.equal(await page.locator('.ac-deny-reason').count(), 0, 'Codex cannot carry a reason with a refusal: no field');
    await page.click('.ac-remember');
    await page.waitForFunction(() => !document.querySelector('.ac-request'));
    assert.deepEqual(codexSeen.approvals.map(answer => [answer.allow, answer.remember]), [[true, true]]);
    assert.equal(await page.locator('.ac-stop').isVisible(), true);
    assert.match(await page.locator('.ac-input').getAttribute('placeholder'), /to send, .* to queue for later/, 'Enter steers a Codex turn, Cmd/Ctrl+Enter queues');
    await page.fill('.ac-input', 'one more thing');
    assert.equal(await page.locator('.ac-send').isVisible(), true, 'Send stays available while Codex works');
    await page.click('.ac-send');
    await page.waitForFunction(() => document.querySelectorAll('.ac-user').length === 2);
    assert.deepEqual(codexSeen.steers, ['one more thing']);
    await page.waitForFunction(() => !document.querySelector('.ac-stop'));
    assert.match(await page.locator('.ac-input').getAttribute('placeholder'), /to send, Shift\+Enter for a new line/);
    // The agent asks the person to choose and to review: options to pick (one or several, or an answer of one's own), a plan to approve or
    // send back, and the changes of an edit.
    await page.evaluate(() => { view.destroy(); return openChat('claude', null); });
    await page.fill('.ac-input', 'please review');
    await page.click('.ac-send');
    await page.waitForSelector('.ac-request.question');
    assert.deepEqual(await page.locator('.ac-question-chip').allTextContents(), ['Features', 'Library']);
    assert.equal(await page.locator('.ac-question-hint').textContent(), 'Select all that apply');
    assert.equal(await page.locator('.ac-request .ac-allow').isDisabled(), true, 'nothing is answered yet');
    assert.equal(await page.locator('.ac-option-preview').textContent(), 'dayjs()');
    await page.locator('.ac-option', { hasText: 'Caching' }).click();
    assert.equal(await page.locator('.ac-request .ac-allow').isDisabled(), true, 'one of two questions answered');
    await page.locator('.ac-option', { hasText: 'Telemetry' }).click();
    await page.locator('.ac-option', { hasText: 'dayjs' }).click();
    assert.equal(await page.locator('.ac-request .ac-allow').isDisabled(), false);
    await page.locator('.ac-option', { hasText: 'date-fns' }).click(); // a single choice replaces the one before
    assert.deepEqual(await page.locator('.ac-option.on .ac-option-label').allTextContents(), ['Caching', 'Telemetry', 'date-fns']);
    await page.locator('.ac-option', { hasText: 'Telemetry' }).click(); // and a pick can be taken back
    await page.locator('.ac-options').nth(1).locator('.ac-option', { hasText: 'Other' }).click();
    assert.equal(await page.locator('.ac-request .ac-allow').isDisabled(), true, 'writing an answer needs the text');
    await page.locator('.ac-options').nth(1).locator('input.ac-question-input').fill('luxon');
    await page.locator('.ac-options').nth(0).locator('.ac-option', { hasText: 'Other' }).click();
    await page.locator('.ac-options').nth(0).locator('input.ac-question-input').fill('Search');
    await page.click('.ac-request .ac-allow');
    await page.waitForSelector('.ac-request.plan');
    assert.deepEqual(reviewSeen[0], { allow: true, remember: false, message: undefined, answers: { 0: ['Caching', 'Search'], 1: 'luxon' } }, 'the picks, with the written answers, go back');

    assert.equal(await page.locator('.ac-plan h1').textContent(), 'The plan');
    assert.equal(await page.locator('.ac-plan strong').textContent(), 'step');
    assert.equal(await page.locator('.ac-plan td').first().textContent(), '1');
    assert.equal(await page.getByRole('button', { name: 'Approve plan' }).count(), 1);
    await page.fill('.ac-plan-feedback', 'Also cover the tests');
    await page.getByRole('button', { name: 'Keep planning' }).click();
    await page.waitForFunction(() => document.querySelector('.ac-plan h1') && document.querySelector('.ac-plan h1').textContent === 'The revised plan');
    assert.deepEqual([reviewSeen[1].allow, reviewSeen[1].message], [false, 'Also cover the tests'], 'the comments go back with the refusal');
    await page.getByRole('button', { name: 'Approve plan' }).click();
    await page.waitForSelector('.ac-diff');
    assert.deepEqual([reviewSeen[2].allow, reviewSeen[2].message], [true, undefined]);

    assert.equal(await page.locator('.ac-request-title').textContent(), 'Edit /work/a.js');
    assert.deepEqual(await page.locator('.ac-request .ac-diff-line').evaluateAll(lines => lines.map(line => [line.className.replace('ac-diff-line ', ''), line.textContent])),
      [['file', '/work/a.js'], ['del', '-const x = 1;'], ['add', '+const x = 2;'], ['ctx', ' log(x);']], 'the edit is shown as what goes and what comes');
    await page.click('.ac-request .ac-allow');
    await page.waitForSelector('.ac-stop', { state: 'detached' });
    assert.equal(reviewSeen[3].allow, true);
    assert.equal(await page.locator('.ac-toolgroup > summary').textContent(), 'Ran 2 commands· 1 failed');
    assert.equal(await page.locator('.ac-failed').textContent(), '· 1 failed');
    assert.equal(await page.locator('.ac-steps .ac-step-icon.error').count(), 1);
    // Approval with keys: the card takes the focus, Enter allows, Escape denies, the keycaps are always shown, and a reason goes with a denial.
    const send = async text => { await page.fill('.ac-input', text); await page.keyboard.press('Enter'); await page.waitForSelector('.ac-request'); };
    const cardFocused = () => page.waitForFunction(() => document.activeElement && document.activeElement.classList.contains('ac-request'), null, { timeout: 3000 });
    const settled = count => page.waitForFunction(n => !document.querySelector('.ac-request') && document.querySelectorAll('.ac-text').length >= n, count, { timeout: 5000 });
    await send('keys allow');
    await cardFocused();
    assert.deepEqual(await page.locator('.ac-request .ac-keycap').allTextContents(), ['Esc', 'Enter'], 'the key hints are shown on every device');
    assert.equal(await page.locator('.ac-deny-reason').getAttribute('placeholder'), 'Tell the agent why (optional)');
    await page.keyboard.press('Enter');
    await page.waitForSelector('.ac-request', { state: 'detached' });
    assert.equal(keySeen[0].allow, true, 'Enter on the card allows');
    await send('keys deny');
    await cardFocused();
    await page.keyboard.press('Escape');
    await page.waitForSelector('.ac-request', { state: 'detached' });
    assert.deepEqual([keySeen[1].allow, keySeen[1].message], [false, undefined], 'Escape on the card denies');
    await send('keys reason');
    await cardFocused();
    await page.locator('.ac-deny-reason').click();
    await page.keyboard.type('wrong folder');
    assert.equal(await page.locator('.ac-request').count(), 1, 'typing in the field does not answer the card');
    await page.keyboard.press('Enter');
    await page.waitForSelector('.ac-request', { state: 'detached' });
    assert.deepEqual([keySeen[2].allow, keySeen[2].message], [false, 'wrong folder'], 'Enter in the field denies with the reason');
    await send('keys field');
    await cardFocused();
    await page.locator('.ac-deny-reason').fill('not this');
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('.ac-deny-reason').inputValue(), '', 'Escape in the field clears it first');
    assert.equal(await page.locator('.ac-request').count(), 1, 'and does not deny');
    await page.keyboard.press('Escape');
    await cardFocused();
    await page.keyboard.press('Escape');
    await page.waitForSelector('.ac-request', { state: 'detached' });
    assert.deepEqual([keySeen[3].allow, keySeen[3].message], [false, undefined]);
    // The person typing: a card that appears does not take the focus, and the composer's Enter and Escape are not the card's.
    await page.fill('.ac-input', 'keys late');
    await page.keyboard.press('Enter');
    await page.fill('.ac-input', 'still typing');
    await page.waitForSelector('.ac-request');
    assert.equal(await page.evaluate(() => document.activeElement.classList.contains('ac-input')), true, 'the composer keeps the focus while text is typed in it');
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('.ac-request').count(), 1, 'Escape in the composer does not deny');
    assert.equal(keySeen.length, 4);
    // Typing a character while the card has the focus sends the focus back to the composer, so the text is not lost.
    await page.fill('.ac-input', '');
    await page.locator('.ac-request').focus();
    await page.keyboard.type('ok');
    assert.equal(await page.inputValue('.ac-input'), 'ok');
    await page.fill('.ac-input', '');
    // Stop stays reachable while the request waits.
    const [stopped] = await Promise.all([page.waitForRequest(request => request.url().endsWith('/interrupt')), page.click('.ac-stop-beside')]);
    assert.equal(stopped.method(), 'POST');
    await page.waitForFunction(() => !document.querySelector('.ac-stop'), null, { timeout: 5000 });
    // Jump to latest: it appears when the list is scrolled up, with a badge for the requests that wait; the place is kept while text streams in.
    const messages = page.locator('.ac-messages');
    const atEnd = () => messages.evaluate(node => node.scrollHeight - node.scrollTop - node.clientHeight < 4);
    await send('scrollrun');
    await page.waitForFunction(() => { const node = document.querySelector('.ac-messages'); return node.scrollHeight > node.clientHeight * 2; });
    await page.waitForFunction(() => { const node = document.querySelector('.ac-messages'); return node.scrollHeight - node.scrollTop - node.clientHeight < 4; });
    assert.equal(await page.locator('.ac-jump').isVisible(), false, 'at the end there is no Jump to latest');
    await messages.evaluate(node => { node.scrollTop = 0; });
    await page.locator('.ac-jump').waitFor({ state: 'visible' });
    assert.equal(await page.locator('.ac-jump').getAttribute('aria-label'), 'Jump to latest');
    assert.equal(await page.locator('.ac-jump-badge').textContent(), '1', 'the badge counts the requests that wait for the person');
    assert.equal(await page.locator('.ac-jump-badge').evaluate(node => getComputedStyle(node).backgroundColor), 'rgb(244, 67, 54)', 'in the error colour');
    await page.locator('.ac-allow').dispatchEvent('click'); // answers without scrolling; text streams in below
    await page.waitForFunction(() => document.querySelectorAll('.ac-text').length >= 48, null, { timeout: 8000 });
    assert.equal(await messages.evaluate(node => node.scrollTop), 0, 'the view keeps its place while new text streams in');
    assert.equal(await page.locator('.ac-jump-badge').count(), 0, 'nothing waits any more: no badge');
    await page.locator('.ac-jump').click();
    await page.waitForFunction(() => { const node = document.querySelector('.ac-messages'); return node.scrollHeight - node.scrollTop - node.clientHeight < 4; });
    assert.equal(await atEnd(), true, 'Jump to latest scrolls to the end');
    await page.locator('.ac-jump').waitFor({ state: 'hidden' });
    // Dictation uses the page's speech model, not the browser's recognizer: a tap starts recording, the next tap stops it, and the recognized
    // text lands in the chat box after what was typed. The page is told nothing is typed yet, then something is.
    const mic = page.locator('.ac-mic');
    assert.ok(await page.evaluate(() => window.voice.attached) >= 1, 'the button is attached to the speech model');
    await page.fill('.ac-input', 'before');
    await mic.click();
    await page.waitForSelector('.ac-mic.listening');
    assert.equal(await page.evaluate(() => window.voice.started), 1, 'a tap starts the recording');
    await page.evaluate(() => window.VoiceInput.say('hello'));
    assert.equal(await page.inputValue('.ac-input'), 'before hello', 'live text follows what was typed, with a space between');
    await page.evaluate(() => window.VoiceInput.say('hello there'));
    assert.equal(await page.inputValue('.ac-input'), 'before hello there', 'the live text is replaced, not appended');
    await page.waitForTimeout(300);
    assert.equal(await page.locator('.ac-mic.listening').count(), 1, 'it keeps recording without holding');
    await mic.click();
    await page.waitForSelector('.ac-mic:not(.listening)');
    assert.deepEqual(await page.evaluate(() => [window.voice.started, window.voice.stopped, window.voice.browser || false]), [1, 1, false], 'the second tap stops it; the browser recognizer is never used');
    assert.equal(await page.inputValue('.ac-input'), 'before hello there', 'the text stays after stopping');
    await mic.click();
    await page.waitForSelector('.ac-mic.listening');
    await page.evaluate(() => window.VoiceInput.say('x'));
    await page.evaluate(() => { window.voice.textarea.value = ''; window.voice.textarea.dispatchEvent(new Event('input', { bubbles: true })); });
    assert.equal(await page.inputValue('.ac-input'), 'before hello there', 'a cancelled recording puts the box back as it was');
    await mic.click();
    await page.waitForSelector('.ac-mic:not(.listening)');
    await page.fill('.ac-input', '');
    // The send button while recording: the recording ends first, and everything spoken up to then (the last words included) is sent.
    const stoppedBefore = await page.evaluate(() => window.voice.stopped);
    const receivedBefore = received.length;
    await mic.click();
    await page.waitForSelector('.ac-mic.listening');
    await page.evaluate(() => window.VoiceInput.say('queued by voice'));
    await page.click('.ac-send');
    await page.waitForSelector('.ac-mic:not(.listening)');
    await page.waitForFunction(() => document.querySelector('.ac-input').value === '');
    assert.equal(await page.evaluate(() => window.voice.stopped), stoppedBefore + 1, 'the send button ended the recording');
    assert.equal(received.length, receivedBefore + 1, 'and sent once');
    assert.equal(received.at(-1).text, 'queued by voice now', 'with the words that came in while it was ending');
    await page.waitForSelector('.ac-stop', { state: 'detached' });
    // The translation switch is shared by desktop and phone, before the microphone.
    // The switches live in the options menu under the input box: open it, act, close it again.
    const inMenu = async action => {
      if (!(await page.locator('.ac-options-list').count())) await page.click('.ac-options-button');
      const result = await action();
      if (await page.locator('.ac-options-list').count()) await page.click('.ac-options-button');
      return result;
    };
    // Keeping the microphone ready is in the options too: off at first, and a tap turns it on or off for the device.
    const keepMic = page.getByRole('switch', { name: /Keeps the microphone on so recording starts faster/ });
    assert.equal(await inMenu(() => keepMic.getAttribute('aria-checked')), 'false', 'the microphone is not kept ready by default');
    assert.equal(await inMenu(() => page.locator('.ac-keep-mic').textContent()), 'Keep the microphone ready');
    await inMenu(() => keepMic.click());
    assert.deepEqual(await page.evaluate(() => window.voice.keepCalls), [true]);
    assert.equal(await inMenu(() => keepMic.getAttribute('aria-checked')), 'true');
    await inMenu(() => keepMic.click());
    assert.deepEqual(await page.evaluate(() => window.voice.keepCalls), [true, false]);
    assert.equal(await inMenu(() => keepMic.getAttribute('aria-checked')), 'false');
    // Voice input turned off in Settings: the composer offers no microphone and no keep-ready switch, and neither leaves a hole (the real page rule, h5.css).
    await page.evaluate(() => document.documentElement.setAttribute('data-voice-off', ''));
    assert.equal(await page.locator('.ac-mic').first().evaluate(node => getComputedStyle(node).display), 'none', 'the composer microphone is hidden');
    assert.equal(await inMenu(() => page.locator('.ac-keep-mic').evaluate(node => getComputedStyle(node).display)), 'none', 'the keep-ready switch is hidden');
    await page.evaluate(() => document.documentElement.removeAttribute('data-voice-off'));
    assert.notEqual(await page.locator('.ac-mic').first().evaluate(node => getComputedStyle(node).display), 'none', 'and it comes back');
    const translation = page.getByRole('switch', { name: 'Translate to English' });
    const translationOn = () => inMenu(() => translation.getAttribute('aria-checked'));
    const flipTranslation = () => inMenu(() => translation.click());
    assert.equal(await translationOn(), 'false');
    assert.equal(await inMenu(() => page.getByRole('switch', { name: 'Collapse the keyboard after sending' }).getAttribute('aria-checked')), 'true', 'collapsing the keyboard after sending is on by default');
    const translatedCalls = [];
    const messageCalls = [];
    let failTranslation = false;
    await page.route('**/api/translate', async route => {
      translatedCalls.push(route.request().postDataJSON());
      await new Promise(resolve => setTimeout(resolve, 150));
      await route.fulfill({ status: failTranslation ? 502 : 200, contentType: 'application/json',
        body: JSON.stringify(failTranslation ? { error: 'Translation timed out; please retry' } : { text: 'Fix the issue\nKeep `a.js`.' }) });
    });
    await page.route('**/conversations/*/messages', async route => {
      messageCalls.push(route.request().postDataJSON());
      await route.fulfill({ contentType: 'application/json', body: '{}' });
    });
    const source = '\u4fee\u590d\u95ee\u9898';
    await page.fill('.ac-input', source);
    await page.locator('.ac-input').press('Enter');
    await page.waitForFunction(() => document.querySelector('.ac-input').value === '');
    assert.equal(messageCalls.at(-1).text, source);
    assert.equal(translatedCalls.length, 0);
    assert.equal(await page.evaluate(() => document.activeElement === document.querySelector('.ac-input')), false, 'the input box is left after sending, so the keyboard folds');
    // With the switch off the box keeps the focus.
    const collapseSwitch = page.getByRole('switch', { name: 'Collapse the keyboard after sending' });
    await inMenu(() => collapseSwitch.click());
    await page.fill('.ac-input', source);
    await page.locator('.ac-input').press('Enter');
    await page.waitForFunction(() => document.querySelector('.ac-input').value === '');
    assert.equal(await page.evaluate(() => document.activeElement === document.querySelector('.ac-input')), true, 'with the switch off the keyboard stays');
    await inMenu(() => collapseSwitch.click());
    await flipTranslation();
    assert.equal(await translationOn(), 'true');
    await page.fill('.ac-input', source);
    await page.locator('input[type=file]').setInputFiles({ name: 'note.txt', mimeType: 'text/plain', buffer: Buffer.from('original file') });
    await page.waitForSelector('.ac-attachments .ac-chip');
    await page.click('.ac-send');
    await page.waitForSelector('.ac-composer[aria-busy="true"]');
    assert.equal(await page.locator('.ac-input').getAttribute('readonly'), '');
    await page.waitForFunction(() => document.querySelector('.ac-input').value === '');
    assert.equal(messageCalls.at(-1).text, 'Fix the issue\nKeep `a.js`.');
    assert.equal(messageCalls.at(-1).files[0].text, 'original file');
    assert.deepEqual(translatedCalls, [{ text: source }]);
    failTranslation = true;
    const sentCount = messageCalls.length;
    await page.fill('.ac-input', source);
    await page.click('.ac-send');
    await page.waitForFunction(() => window.notices.includes('Translation timed out; please retry'));
    assert.equal(await page.inputValue('.ac-input'), source, 'failed translation keeps the draft');
    assert.equal(messageCalls.length, sentCount, 'failed translation sends nothing');
    await flipTranslation();
    await page.locator('.ac-input').press('Enter');
    await page.waitForFunction(() => document.querySelector('.ac-input').value === '');
    assert.equal(messageCalls.at(-1).text, source, 'turning translation off restores direct sending');
    await flipTranslation();
    // Each chat keeps its own translation switch: it is saved on the server, a new chat starts with it off, and the chat that had it on has it on again.
    assert.equal(await translationOn(), 'true');
    const rowsWithSwitch = async () => (await page.evaluate(() => api.get(`${base}/conversations`))).filter(row => row.translate);
    await page.waitForFunction(() => api.get(`${base}/conversations`).then(rows => rows.some(row => row.translate)));
    const [onRow] = await rowsWithSwitch();
    assert.equal((await rowsWithSwitch()).length, 1, 'only this chat has the switch on');
    await page.evaluate(() => { view.destroy(); return openChat('claude', null); });
    await page.waitForSelector('.ac-options-button');
    assert.equal(await translationOn(), 'false', 'a new chat starts with the switch off');
    await page.evaluate(row => { view.destroy(); return openChat('claude', { conversation: row }); }, onRow);
    await page.waitForSelector('.ac-options-button');
    assert.equal(await translationOn(), 'true', 'the chat that had the switch on has it on again');
    await flipTranslation();
    await page.waitForFunction(() => api.get(`${base}/conversations`).then(rows => rows.every(row => !row.translate)));
    assert.equal((await rowsWithSwitch()).length, 0, 'turning it off is saved too');
    for (const width of [390, 1024]) {
      await page.setViewportSize({ width, height: 780 });
      assert.equal(await page.locator('.ac-options-button').isVisible(), true);
      assert.equal(await page.locator('.ac-box').evaluate(node => node.scrollWidth <= node.clientWidth), true, 'the input row fits');
      await page.screenshot({ path: `/tmp/t-agent-translate-${width}.png` });
    }
    // The suggested next message: shown after the turn, a tap sends it, Tab (or the pencil) puts it in the box to edit, it survives a reload
    // and goes away when the person sends something else.
    await page.unroute('**/conversations/*/messages'); // from here the messages reach the server
    const sent = [];
    page.on('request', request => { if (request.method() === 'POST' && /\/messages$/.test(request.url())) sent.push(request.postDataJSON()); });
    await page.setViewportSize({ width: 390, height: 780 });
    await page.evaluate(() => { view.destroy(); return openChat('claude', null); });
    await page.waitForSelector('.ac-options-button');
    assert.equal(await page.locator('.ac-suggestion').count(), 0, 'nothing is suggested in a new chat');
    await page.fill('.ac-input', 'suggest one');
    await page.locator('.ac-input').press('Enter');
    await page.waitForSelector('.ac-suggestion');
    assert.equal(await page.locator('.ac-suggestion-text').textContent(), 'queued: run it');
    assert.equal(await page.locator('.ac-suggestion-label').textContent(), 'Next');
    await page.screenshot({ path: '/tmp/t-agent-suggestion.png' });
    await page.locator('.ac-input').press('Tab');
    assert.equal(await page.inputValue('.ac-input'), 'queued: run it', 'Tab takes it into the box');
    assert.equal(await page.locator('.ac-suggestion').count(), 0, 'it is gone once it is in the box');
    await page.fill('.ac-input', '');
    await page.fill('.ac-input', 'suggest two');
    await page.locator('.ac-input').press('Enter');
    await page.waitForSelector('.ac-suggestion');
    await page.locator('.ac-suggestion button[aria-label="Edit before sending"]').click();
    assert.equal(await page.inputValue('.ac-input'), 'queued: run it', 'the pencil does the same');
    await page.fill('.ac-input', '');
    await page.fill('.ac-input', 'suggest three');
    await page.locator('.ac-input').press('Enter');
    await page.waitForSelector('.ac-suggestion');
    const keep = await page.evaluate(() => window.conversation);
    await page.evaluate(row => { view.destroy(); return openChat('claude', { conversation: row }); }, keep);
    await page.waitForSelector('.ac-suggestion');
    assert.equal(await page.locator('.ac-suggestion-text').textContent(), 'queued: run it', 'a reopened chat shows it again');
    await page.locator('.ac-input').fill('x');
    assert.equal(await page.locator('.ac-suggestion').count(), 0, 'it makes room while the person types');
    await page.locator('.ac-input').fill('');
    await page.waitForSelector('.ac-suggestion');
    const before = sent.length;
    await page.locator('.ac-suggestion-send').click();
    await page.waitForFunction(() => !document.querySelector('.ac-suggestion'));
    assert.equal(sent.length, before + 1, 'a tap sends it');
    assert.equal(sent.at(-1).text, 'queued: run it');
    await page.waitForFunction(() => document.body.textContent.includes('Got the queued message.') && !document.querySelector('.ac-stop'));
    // The person can also send something else, or dismiss it.
    await page.fill('.ac-input', 'suggest four');
    await page.locator('.ac-input').press('Enter');
    await page.waitForSelector('.ac-suggestion');
    await page.locator('.ac-suggestion button[aria-label="Dismiss the suggestion"]').click();
    assert.equal(await page.locator('.ac-suggestion').count(), 0);
    await page.fill('.ac-input', 'suggest five');
    await page.locator('.ac-input').press('Enter');
    await page.waitForSelector('.ac-suggestion');
    await page.fill('.ac-input', 'something else');
    await page.locator('.ac-input').press('Enter');
    await page.waitForFunction(() => !document.querySelector('.ac-suggestion'));
    assert.equal(await page.locator('.ac-box').evaluate(node => node.scrollWidth <= node.clientWidth), true, 'the input row still fits');
    // Tap to translate: a switch in the options (off by default); with it on a tap on an English word of a message shows its meaning.
    const wordSwitch = page.getByRole('switch', { name: /Tap an English word in a message/ });
    assert.equal(await inMenu(() => wordSwitch.getAttribute('aria-checked')), 'false', 'off by default');
    assert.equal(await inMenu(() => page.locator('.ac-word-translate').textContent()), 'Translate words on tap');
    const lookups = [];
    await page.route('**/api/translate/word', route => { lookups.push(route.request().postDataJSON()); return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ word: lookups.at(-1).word, base: 'queue', phonetic: '/kjuː/', pos: 'n.', meaning: '\u961f\u5217' }) }); });
    const wordInChat = async word => page.evaluate(target => {
      for (const holder of document.querySelectorAll('.agent-chat .ac-text')) {
        const walker = document.createTreeWalker(holder, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          const at = node.data.indexOf(target);
          if (at < 0) continue;
          node.parentElement.scrollIntoView({ block: 'center' }); // the chat is long: bring the word into view before measuring it
          const range = document.createRange();
          range.setStart(node, at); range.setEnd(node, at + target.length);
          const rect = range.getBoundingClientRect();
          return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
        }
      }
      return null;
    }, word);
    const at = await wordInChat('queued');
    assert.ok(at, 'a message with the word is on the page');
    await page.mouse.click(at.x, at.y);
    await page.waitForTimeout(200);
    assert.equal(await page.locator('.wt-popup').count(), 0, 'nothing happens while it is off');
    await inMenu(() => wordSwitch.click());
    assert.equal(await inMenu(() => wordSwitch.getAttribute('aria-checked')), 'true');
    assert.equal(await page.evaluate(() => WordTranslate.enabled), true, 'the real option is on');
    const again = await wordInChat('queued');
    await page.mouse.click(again.x, again.y);
    await page.waitForSelector('.wt-meaning');
    assert.equal(await page.locator('.wt-meaning').textContent(), '\u961f\u5217');
    assert.deepEqual(lookups.map(item => item.word), ['queued']);
    assert.match(lookups[0].context, /Got the queued message/);
    await inMenu(() => wordSwitch.click());
    assert.equal(await page.locator('.wt-popup').count(), 0, 'turning it off closes the popup');
    // Sub-agents: a tab row ("Main" and one tab per Task call), a read-only view of the sub-agent, and a way back; the main view hides the sub-agent's items.
    assert.equal(await page.locator('.ac-subagents').count(), 0, 'no tabs while there is no sub-agent');
    await page.getByRole('button', { name: 'Allow', exact: true }).click(); // the turn of the earlier message still waits for its permission: let it end, so the next message starts a turn
    await page.waitForFunction(() => !document.querySelector('.ac-stop'));
    await page.fill('.ac-input', 'run a subagent');
    await page.locator('.ac-input').press('Enter');
    await page.waitForSelector('.ac-subagents');
    await page.waitForFunction(() => document.body.innerText.includes('Main agent is back.'));
    const tabs = () => page.locator('.ac-subagent').evaluateAll(nodes => nodes.map(node => [node.dataset.view, node.classList.contains('current'), node.textContent]));
    assert.deepEqual(await tabs(), [['', true, 'Main'], ['task1', false, 'Scan the repoDone']]);
    assert.equal(await page.locator('.agent-chat').evaluate(node => node.scrollWidth <= node.clientWidth), true, 'the tabs fit the chat');
    assert.equal(await page.evaluate(() => document.body.innerText.includes('Inside the sub-agent')), false, 'the main view hides what the sub-agent said');
    await page.evaluate(() => { for (let node = document.querySelector('.ac-subagent-view').closest('details'); node; node = node.parentElement && node.parentElement.closest('details')) node.open = true; }); // the step sits in a group that is closed
    await page.locator('.ac-subagent-view').click(); // the Task call in the main view opens its sub-agent
    assert.deepEqual((await tabs()).map(tab => tab[1]), [false, true]);
    await page.waitForFunction(() => document.body.innerText.includes('Inside the sub-agent'));
    assert.equal(await page.evaluate(() => document.body.innerText.includes('Main agent is back.')), false, 'the sub-agent view hides the main agent');
    assert.equal(await page.locator('.ac-input').isVisible(), false, 'a sub-agent is read-only: no input');
    assert.match(await page.locator('.ac-subagent-note').textContent(), /only read it here/);
    await page.getByRole('button', { name: 'Back to the main agent' }).click();
    assert.deepEqual((await tabs()).map(tab => tab[1]), [true, false]);
    assert.equal(await page.locator('.ac-input').isVisible(), true, 'the input is back');
    assert.equal(await page.locator('.ac-subagent-note').count(), 0);
    await page.locator('.ac-subagent[data-view="task1"]').click(); // a tab switches too, and Main switches back
    await page.waitForSelector('.ac-subagent-note');
    await page.locator('.ac-subagent[data-view=""]').click();
    await page.waitForFunction(() => document.body.innerText.includes('Main agent is back.'));
    // The unsent message of a conversation follows it (the shared page state of the real page, here a stand-in store; the real controller of
    // public/js/continue-drafts.js): back after the chat is closed and opened again, not in another conversation, cleared on send, and a draft
    // from another device fills an empty box.
    {
      const second = await browser.newPage({ viewport: { width: 390, height: 780 } });
      await second.addInitScript(() => {
        const listeners = new Set();
        const map = new Map();
        window.TAPageState = {
          get: name => (map.has(name) ? map.get(name) : undefined),
          set: (name, value) => { map.set(name, value === undefined ? null : value); for (const listener of listeners) listener([name]); },
          store: { getItem: name => localStorage.getItem(name), setItem: (name, value) => localStorage.setItem(name, value), removeItem: name => localStorage.removeItem(name) },
          keys: () => [...map.keys()], send() {}, subscribe: listener => { listeners.add(listener); return () => listeners.delete(listener); },
        };
      });
      await second.goto(`${origin}/harness`);
      await second.addScriptTag({ url: '/js/continue-drafts.js' });
      const mountChat = (ident, slot) => second.evaluate(async ([where, name]) => {
        if (window.view) window.view.destroy();
        window.convs = window.convs || {};
        const conversation = window.convs[name] || (window.convs[name] = await AgentChat.open(window.api, window.base, 'claude', null));
        window.view = AgentChat.mount(document.getElementById('host'), { api: window.api, base: window.base, conversation, onClose() {}, notify() {}, draftIdent: where ? { ...where, terminal: `chat-${conversation.id}` } : null });
        return conversation.id;
      }, [ident, slot]);
      const where = { instance: 'engine-1', task: String(task.id) };
      const first = await mountChat(where, 'A');
      await second.waitForSelector('.ac-input');
      await second.fill('.ac-input', 'half a message about the build');
      await second.locator('.ac-input').blur();
      assert.ok((await second.evaluate(() => TAPageState.keys())).some(name => name.startsWith('ta-draft:')), 'a draft key in the shared page state');
      await mountChat(where, 'A');
      await second.waitForSelector('.ac-input');
      assert.equal(await second.inputValue('.ac-input'), 'half a message about the build', 'back after the chat was opened again');
      await mountChat(where, 'B');
      await second.waitForSelector('.ac-input');
      assert.equal(await second.inputValue('.ac-input'), '', 'not in another conversation');
      await mountChat(where, 'A');
      await second.waitForSelector('.ac-input');
      assert.equal(await second.inputValue('.ac-input'), 'half a message about the build');
      await second.locator('.ac-input').press('Enter');
      await second.waitForFunction(() => document.querySelector('.ac-input').value === '');
      await mountChat(where, 'A');
      await second.waitForSelector('.ac-input');
      assert.equal(await second.inputValue('.ac-input'), '', 'a sent message does not come back');
      // Another device writes a draft for this conversation: it fills the empty box.
      await second.evaluate(([id, ident]) => {
        const key = TAContinue.draftKey(`${ident.instance}|${ident.task}|chat-${id}`);
        TAPageState.set(key, { instance: ident.instance, task: ident.task, terminal: `chat-${id}`, text: 'typed on the phone', at: Date.now(), client: 'phone', device: 'other-device' });
      }, [first, where]);
      await second.waitForFunction(() => document.querySelector('.ac-input').value === 'typed on the phone');
      // Without an engine id nothing is kept.
      await mountChat(null, 'A');
      await second.waitForSelector('.ac-input');
      assert.equal(await second.inputValue('.ac-input'), '');
      await second.close();
    }
    assert.deepEqual(await page.evaluate(() => [notes.length, permissionAsks]), [0, 0], 'no system notification and no permission request in the whole run');
    console.log('Agent chat view: streaming, permissions, stop, access level, attachments, reopen, Codex questions and steering, tool steps, choices and reviews passed.');
  } finally {
    await browser.close();
    server.closeAllConnections();
    server.close();
    db.close();
    fs.rmSync(data, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
