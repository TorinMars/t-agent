'use strict';
// The registry of the settings an agent session can read and change with `tcli settings` ("tcli settings" in docs/design/agent-settings.md). Pure data and
// pure functions: no database, no services. Every read and write is a request to the page's own route (services/agent-settings.js runs it), so validation,
// settings sync, forwarding to the main engine, events to open pages and side effects are the page's. There is no second write path.
//
// An entry: { id, part (an id of PARTS in scripts/h5-shell/settings-tabs.mjs), title (the page's English text), description, scope ('shared' | 'device'),
// type ('boolean' | 'text' | 'integer' | 'enum' | 'list' | 'object' | 'map' | 'secret' | 'info'), values (enum), min / max, level ('normal' | 'confirm' |
// 'page', or a function (old, next) -> one of them), rule (the words for a function level), where (the place on the page, for `page`), device (can be read
// and changed on a linked engine with --engine: its route is on the allowlist of routes/device-settings.js), read: { path, pick(answer) },
// write: (value, answer) -> [{ method, path, body }], managesOthers: (value, answer) -> boolean (the write changes another engine or device) }.
//
// Levels: 'normal' is applied at once, recorded and undoable; 'confirm' waits for the person on a page; 'page' is refused. A secret is read only as
// 'set' / 'not set'. When unsure, the stricter level.

const LEVELS = Object.freeze(['normal', 'confirm', 'page']);

const set = value => (value ? 'set' : 'not set');
const at = (object, path) => path.split('.').reduce((value, key) => (value === null || value === undefined ? undefined : value[key]), object);
const field = (path, key) => ({ path, pick: answer => at(answer, key) ?? null });
const send = (method, path, body) => [{ method, path, body }];

// A confirm when the value goes one way: `opens(next)` is what widens access or can stop work.
const whenOn = (old, next) => (next === true ? 'confirm' : 'normal');
const whenOff = (old, next) => (next === false ? 'confirm' : 'normal');

// The Settings group of each part that has entries (`--group`, the headings of the list). The server cannot load the page's sources, so this is its copy of
// what PARTS of scripts/h5-shell/settings-tabs.mjs says; test/settings-registry.test.js compares them.
const GROUP_PARTS = {
  'new-sessions': ['agent-config', 'restart-continue', 'shared-rules', 'agent-skills-wanted'],
  translation: ['translate', 'voice'],
  't-attention': ['attention-start', 'attention-guide', 'notifier-plugins', 'notify-rules', 'attention-calm', 'attention-summary'],
  plugins: ['telegram', 'plugin-market', 'listeners', 'widget-language', 'widget-enabled'],
  engines: ['main-engine', 'engine-name', 'link', 'peer-fs', 'engine-exec', 'sign-in', 'device-info', 'task-list-devices', 'workdir', 'claude-code', 'claude-chat-limit'],
  'keys-storage': ['cos', 'oss', 'bailian', 'deepseek', 'glm'],
  'account-security': ['access-alerts', 'linked-answers', 'access', 'authenticator', 'passkeys', 'access-devices', 'cli-tokens'],
  'phone-mac-apps': ['mac-app', 'iphone-app', 'android-app'],
  'app:browser': ['browser-app-default', 'browser-app-remote', 'browser-ext', 'browser-phone'],
  'app:mail': ['mail-accounts'],
  'app:learn': ['learn-enabled', 'learn-settings'],
  'app:news': ['news-feeds'],
  'usage-recording': ['usage-record', 'usage-time-record'],
  'app:memories': ['usage-digest'],
  'app:engine-proxy': ['engine-proxy'],
  'app:mesh': ['mesh'],
  'app:clipboard': ['clipboard'],
  'app:editor': ['editor'],
  'app:input': ['input'],
  'connection-details': ['public-address', 'advanced', 'connect', 'remote'],
};
const GROUP_OF = new Map(Object.entries(GROUP_PARTS).flatMap(([group, parts]) => parts.map(part => [part, group])));

const entries = [];
const add = entry => entries.push({ scope: 'shared', level: 'normal', device: false, group: GROUP_OF.get(entry.part), ...entry });

// A switch over GET <path> -> { <key>: boolean } and <method> <path> { <name>: value }.
const toggle = (id, part, title, path, { key = 'enabled', name = key, method = 'PUT', ...more }) => add({
  id, part, title, type: 'boolean', read: field(path, key), write: value => send(method, path, { [name]: value }), ...more,
});
// A read-only entry of something that is only changed on the page: a key, a password, a sign-in.
const pageOnly = (id, part, title, where, { read, ...more } = {}) => add({ id, part, title, type: read ? (more.type || 'info') : 'info', level: 'page', where, read, ...more });
const secret = (id, part, title, where, path, pick, more = {}) => add({ id, part, title, type: 'secret', level: 'page', where, read: { path, pick: answer => set(pick(answer)) }, ...more });

// ---- New sessions ----
const PERMISSION_RANK = { plan: 0, default: 1, '': 1, dontAsk: 2, acceptEdits: 2, auto: 3, bypassPermissions: 4 };
const claudeDefault = (id, key, title, type, more = {}) => add({
  id, part: 'agent-config', title, type,
  read: { path: '/agent-config', pick: answer => (answer && answer.defaults && answer.defaults.claude && answer.defaults.claude[key]) || '' },
  // The save replaces all the values of Claude, so the other ones are sent back as they are.
  write: (value, answer) => send('PUT', '/agent-config/defaults', { tool: 'claude', values: { ...((answer && answer.defaults && answer.defaults.claude) || {}), [key]: String(value) } }),
  ...more,
});
claudeDefault('sessions.model', 'model', 'Default model', 'text', { description: 'The model of a new Claude session (an alias such as fable, opus, sonnet or haiku, or a full model ID). Empty: Claude Code decides.' });
claudeDefault('sessions.effort', 'effort', 'Default reasoning effort', 'enum', { values: ['', 'low', 'medium', 'high', 'xhigh', 'max'], description: 'The thinking effort of a new Claude session.' });
claudeDefault('sessions.permission', 'permission', 'Default permissions', 'enum', {
  values: ['', 'default', 'acceptEdits', 'plan', 'auto', 'dontAsk', 'bypassPermissions'],
  description: 'The approval level of a new Claude session.',
  level: (old, next) => (next === '' && old !== '' ? 'confirm' : (PERMISSION_RANK[next] ?? 4) > (PERMISSION_RANK[old] ?? 4) ? 'confirm' : 'normal'),
  rule: 'confirm when the new level asks less than the old one (or hands the choice back to Claude Code)',
});
claudeDefault('sessions.reply-language', 'language', 'Reply language', 'text', { description: 'The language Claude replies in by default.' });
claudeDefault('sessions.thinking', 'alwaysThinking', 'Thinking on by default', 'enum', { values: ['', 'true', 'false'] });
claudeDefault('sessions.co-author', 'coAuthor', 'Add Co-Authored-By to commits', 'enum', { values: ['', 'true', 'false'] });
claudeDefault('sessions.retention-days', 'cleanupDays', 'Session retention (days)', 'text', { description: 'Session records older than this are removed.', level: 'confirm' });
toggle('sessions.restart-continue', 'restart-continue', 'Continue interrupted sessions after a restart', '/restart-continue', {});
add({
  id: 'sessions.claude-chat-limit', part: 'claude-chat-limit', title: 'Chat session processes at once', type: 'integer', min: 1, max: 32, scope: 'device', device: true,
  description: 'How many chat sessions of this computer may keep a Claude process running (each takes several hundred MB). Idle ones end first.',
  read: field('/claude-chat-settings', 'max_live'), write: value => send('PUT', '/claude-chat-settings', { max_live: value }),
});
add({
  id: 'sessions.shared-rules', part: 'shared-rules', title: 'Shared rules', type: 'text', level: 'confirm',
  description: 'The Claude rules of every device. The value is the whole text.',
  read: field('/shared-rules', 'content'),
  write: (value, answer) => send('PUT', '/shared-rules', { content: value, base_revision: answer.content_revision }),
});
for (const name of ['t-attention', 'tcli', 'browser']) add({
  id: `skills.${name}`, part: 'agent-skills-wanted', title: `Skill: ${name}`, type: 'boolean', level: whenOn, rule: 'confirm to turn on',
  description: `Whether every engine installs the ${name} skill for agent sessions.`,
  read: { path: '/agent-skills/wanted', pick: answer => (answer && answer.skills && typeof answer.skills[name] === 'boolean' ? answer.skills[name] : null) },
  write: value => send('PUT', '/agent-skills/wanted', { skills: { [name]: value } }),
});

// The three favourite combinations of a Claude chat's model menu ("Favourite combinations" in docs/design/claude-chat-page.md), edited in that menu:
// keys of the shared page state, each a JSON text. Null: never set, the page's default (Fable with Max, Sonnet with High, empty).
for (const n of [1, 2, 3]) add({
  id: `sessions.favourite-${n}`, part: 'agent-config', title: `Favourite combination ${n}`, type: 'object',
  description: 'A model and effort of the chat model menu: { "model": "sonnet", "effort": "high" }; an empty model empties the slot.',
  read: {
    path: '/page-state',
    pick: answer => { try { return JSON.parse(answer.keys[`h5-chat-combo-${n}`]); } catch { return null; } },
  },
  write: value => send('PUT', '/page-state', { keys: { [`h5-chat-combo-${n}`]: JSON.stringify({ model: String(value.model || ''), effort: String(value.effort || '') }) } }),
});

pageOnly('sessions.status-line', 'agent-config', 'Status line command', 'Settings, New sessions, Defaults for new sessions', {
  type: 'text', description: 'A command the status line runs on that machine.',
  read: { path: '/agent-config', pick: answer => (answer && answer.defaults && answer.defaults.claude && answer.defaults.claude.statusLine) || '' },
});

// ---- Translation and voice input ----
const translation = (id, title, key, type, more = {}) => add({
  id, part: 'translate', title, type, read: field('/translate/config', key),
  // Saving takes the provider in use with its model; an empty key keeps the saved one.
  write: (value, answer) => send('PUT', '/translate/config', { provider: answer.provider, model: answer.model, baseUrl: answer.baseUrl, enabled: answer.enabled, [key]: value }),
  ...more,
});
translation('translation.enabled', 'Translation', 'enabled', 'boolean');
translation('translation.provider', 'Translation service', 'provider', 'text', { description: 'The translation provider in use (a provider with a saved key).', write: (value, answer) => send('PUT', '/translate/config', { provider: value, enabled: answer.enabled, model: at(answer, `providers.${value}.model`), baseUrl: at(answer, `providers.${value}.baseUrl`) }) });
translation('translation.model', 'Translation model', 'model', 'text');
translation('translation.instructions', 'Glossary and preferences', 'instructions', 'text');
translation('translation.review-before-send', 'Review before sending', 'review_before_send', 'boolean');
// These two are saved by themselves (no key needed).
translation('translation.typed-send', 'When you press Send', 'typed_send', 'enum', { values: ['typed', 'translated', 'box'], description: 'Send as typed, send translated, or translate into the box without sending. The EN button and Option/Alt+Enter do the other send.', write: value => send('PUT', '/translate/config', { typed_send: value }) });
translation('translation.voice-release', 'When you release the mic', 'voice_release', 'enum', { values: ['send_translated', 'send_spoken', 'box_translated', 'box_spoken'], description: 'Send or put into the box, translated or as spoken.', write: value => send('PUT', '/translate/config', { voice_release: value }) });
secret('translation.api-key', 'translate', 'Translation API key', 'Settings, Translation and voice input', '/translate/config', answer => answer.hasApiKey);
pageOnly('translation.endpoint', 'translate', 'Translation endpoint', 'Settings, Translation and voice input', { description: 'The API key is sent to this address.', read: field('/translate/config', 'baseUrl') });
const voice = (id, title, key, type, more = {}) => add({
  id, part: 'voice', title, type, read: field('/speech/config', key),
  // The model and the switch of a save default to other values, so the ones in use are sent along.
  write: (value, answer) => send('PUT', '/speech/config', { model: answer.model, enabled: answer.enabled, [key]: value }), ...more,
});
voice('voice.enabled', 'Voice input', 'enabled', 'boolean');
voice('voice.provider', 'Recognition engine', 'provider', 'enum', { values: ['bailian', 'tencent'], description: 'Alibaba Cloud Bailian or Tencent Cloud. Tencent Cloud uses the key of the COS settings.' });
voice('voice.tencent-model', 'Tencent Cloud model', 'tencentModel', 'text', { description: 'The engine_model_type. Empty: follows the voice input language.' });
voice('voice.language', 'Voice input language', 'language', 'text');
voice('voice.model', 'Voice input model', 'model', 'text');
voice('voice.hot-words', 'Hot words', 'hotwords', 'text');
secret('voice.api-key', 'voice', 'Voice input API key', 'Settings, Translation and voice input', '/speech/config', answer => answer.hasApiKey || answer.has_key);

// ---- T-Attention ----
add({
  id: 'attention.open-at-start', part: 'attention-start', title: 'Open at start', type: 'enum', values: ['attention', 'session'],
  description: 'What the page shows first: the T-Attention panel over the last session (attention), or only the last session (session).',
  read: { path: '/page-state', pick: answer => (answer && answer.keys && answer.keys['h5-open-at-start'] === 'session' ? 'session' : 'attention') },
  write: value => send('PUT', '/page-state', { keys: { 'h5-open-at-start': value } }),
});
add({
  id: 'attention.setup-guide-closed', part: 'attention-guide', title: 'Setup guide closed', type: 'boolean',
  read: field('/attention/settings/guide', 'dismissed'), write: value => send('PUT', '/attention/settings/guide', { dismissed: value }),
});
for (const name of ['email', 'telegram', 'android', 'widget']) add({
  id: `notifiers.${name}`, part: name === 'telegram' ? 'telegram' : 'notifier-plugins', title: `Notifier: ${name}`, type: 'boolean',
  description: `Whether T-Attention sends notices through ${name}. Its address and keys are set on the page.`,
  read: field(`/attention/plugins/${name}/config`, 'enabled'), write: value => send('PUT', `/attention/plugins/${name}/config`, { enabled: value }),
});
pageOnly('notifiers.accounts', 'notifier-plugins', 'Notifier addresses and keys', 'Settings, T-Attention, Notifiers', {});
const ruleOf = part => (id, title, key, type, more = {}) => add({
  id: `notify.${id}`, part, title, type, read: field('/attention-notify/config', `rules.${key}`),
  write: value => send('PUT', '/attention-notify/config', { [key]: value }), ...more,
});
const rule = ruleOf('notify-rules'); // "When to tell me" of T-Attention's page
const calm = ruleOf('attention-calm'); // "Staying calm" of the same page
rule('statuses', 'Statuses that notify', 'statuses', 'list');
rule('modes', 'How each notifier sends', 'modes', 'object');
calm('quiet-hours', 'Quiet hours', 'quietHours', 'object', { description: '{ "enabled": true, "start": "22:00", "end": "08:00", "timeZone": "" }' });
calm('message-delay-minutes', 'Delay before a message (minutes)', 'messageDelayMinutes', 'integer');
calm('call-delay-minutes', 'Delay before a call (minutes)', 'callDelayMinutes', 'integer');
calm('rate-limit', 'Message and call limits per hour', 'rateLimit', 'object');
calm('agent-messages', 'Agent sessions may send messages', 'agentMessages', 'boolean', { level: whenOn, rule: 'confirm to turn on' });
calm('updates', 'Messages that are not urgent', 'updates', 'enum', { values: ['quiet', 'bubble'] });
rule('public-address', 'Page address used in messages', 'publicUrl', 'text', { level: 'confirm' });
const summary = (id, title, key, type, more = {}) => add({
  id: `summary.${id}`, part: 'attention-summary', title, type, read: field('/attention/settings/summary', key),
  write: value => send('PUT', '/attention/settings/summary', { [key]: value }), ...more,
});
summary('enabled', 'AI summary', 'enabled', 'boolean');
summary('provider', 'AI summary provider', 'provider', 'text');
summary('model', 'AI summary model', 'model', 'text');

// ---- Account and engines ----
add({
  id: 'engines.main', part: 'main-engine', title: 'Main engine', type: 'text', level: 'confirm',
  description: 'The instance id of the engine that holds the shared settings.',
  read: field('/main-engine', 'main.instance_id'), write: value => send('PUT', '/main-engine', { instance_id: value || null }),
});
add({ id: 'engines.name', part: 'engine-name', title: 'Device name', type: 'text', scope: 'device', read: field('/system/engine-name', 'name'), write: value => send('PUT', '/system/engine-name', { name: value }) });
pageOnly('engines.links', 'link', 'Linked devices', 'Settings, Engines (linking needs a pairing code)', {
  scope: 'device', read: { path: '/remote-servers', pick: answer => (Array.isArray(answer) ? answer : []).map(item => ({ name: item.name, status: item.status })) },
});
toggle('engines.file-access', 'peer-fs', 'Sessions can read files on linked devices', '/peer-fs/settings', { scope: 'device', device: true, level: 'confirm' });
toggle('engines.commands', 'engine-exec', 'Let the main engine run commands here', '/engine-exec/settings', { scope: 'device', device: true, level: 'confirm' });
toggle('engines.accept-sign-in', 'sign-in', 'Accept sign-in from linked devices', '/sign-in-handover/settings', { key: 'accept', scope: 'device', device: true, level: 'confirm' });
add({
  id: 'engines.update-source', part: 'device-info', title: 'Get updates from', type: 'enum', values: ['auto', 'main', 'github'], scope: 'device', device: true, level: 'confirm',
  description: 'Automatic: from GitHub; from the main engine when GitHub cannot be read.',
  read: field('/system/update-source', 'setting'), write: value => send('PUT', '/system/update-source', { source: value }),
});
toggle('engines.update-background', 'device-info', 'Update in the background', '/system/update-background', {
  scope: 'device', device: true, level: 'confirm', description: 'A version that needs no restart installs by itself; others are downloaded ahead and wait for your restart.',
});
toggle('engines.company-computer', 'device-info', 'Company computer', '/device-tier', { key: 'company_computer', scope: 'device', device: true, level: 'confirm' });
add({
  id: 'engines.task-list-hidden', part: 'task-list-devices', title: 'Devices hidden from the task list', type: 'list',
  description: 'The keys of the devices the task list does not show.',
  read: field('/task-list/hidden-devices', 'hidden'), write: value => send('PUT', '/task-list/hidden-devices', { hidden: value }),
});
add({
  id: 'engines.work-dir', part: 'workdir', title: 'Working directory', type: 'text', scope: 'device', device: true,
  description: 'The root folder of new tasks. Empty: the default.',
  read: { path: '/auth/me', pick: answer => answer.work_dir || '' }, write: value => send('PUT', '/auth/settings', { work_dir: value }),
});
add({
  id: 'engines.claude-code-source', part: 'claude-code', title: 'Claude Code', type: 'enum', values: ['auto', 'managed', 'system'], scope: 'device', device: true, level: 'confirm',
  description: 'Which claude a session starts.', read: field('/claude-code', 'source'), write: value => send('PUT', '/claude-code', { source: value }),
});

toggle('engines.claude-code-auto-update', 'claude-code', 'Keep Claude Code up to date with T-Agent', '/claude-code', {
  key: 'auto_update', scope: 'device', device: true, level: 'confirm', description: 'Install the version T-Agent pins after an update, where T-Agent keeps its own Claude Code.',
});

// ---- Keys and storage ----
add({ id: 'storage.upload-provider', part: 'cos', title: 'Use for image and file upload', type: 'enum', values: ['', 'oss', 'cos', 'engine'], read: field('/oss/config', 'uploadProvider'), write: value => send('PUT', '/oss/upload-provider', { uploadProvider: value }) });
toggle('storage.upload-backup', 'cos', 'Back up stored files to the cloud every day', '/oss/upload-backup', {});
toggle('storage.oss-agent-access', 'oss', 'Agent sessions can use OSS with tcli', '/oss/agent-access', { level: whenOn, rule: 'confirm to turn on' });
pageOnly('storage.cos', 'cos', 'Tencent Cloud COS', 'Settings, Keys and storage', {
  read: { path: '/oss/config', pick: answer => ({ upload: answer.uploadProvider || '', keys: set(at(answer, 'providers.cos.hasAccessKeySecret')) }) },
});
pageOnly('storage.oss', 'oss', 'Alibaba Cloud OSS', 'Settings, Keys and storage', {
  read: { path: '/oss/config', pick: answer => ({ upload: answer.uploadProvider || '', keys: set(at(answer, 'providers.oss.hasAccessKeySecret')) }) },
});
secret('keys.bailian', 'bailian', 'Bailian key', 'Settings, Keys and storage', '/learn/speech/status', answer => at(answer, 'bailian.has_key'));
secret('keys.deepseek', 'deepseek', 'DeepSeek key', 'Settings, Keys and storage', '/agent-backends/settings', answer => at(answer, 'backends.deepseek.keySet'));
secret('keys.glm', 'glm', 'GLM key', 'Settings, Keys and storage', '/agent-backends/settings', answer => at(answer, 'backends.glm.keySet'));
for (const [backend, label] of [['deepseek', 'DeepSeek'], ['glm', 'GLM']]) for (const [suffix, key, name] of [['model', 'model', 'model'], ['small-model', 'small_model', 'small model']]) add({
  id: `backends.${backend}.${suffix}`, part: backend, title: `${label} ${name}`, type: 'text',
  read: { path: '/agent-backends/settings', pick: answer => at(answer, `backends.${backend}.claude.${key}`) ?? null },
  write: value => send('PUT', '/agent-backends/settings', { backend, [`claude_${key}`]: value }),
});
add({
  id: 'backends.glm.region', part: 'glm', title: 'GLM region', type: 'text', level: 'confirm', description: 'The host the GLM key is sent to.',
  read: field('/agent-backends/settings', 'backends.glm.region'), write: value => send('PUT', '/agent-backends/settings', { backend: 'glm', region: value }),
});

// ---- Account and security ----
toggle('security.access-alerts', 'access-alerts', 'Alert me about new devices', '/access/settings', { key: 'access_alerts', level: whenOff, rule: 'confirm to turn off' });
toggle('security.linked-answers', 'linked-answers', 'Accept answers to requests from linked devices', '/linked-answers', {
  level: whenOn, rule: 'confirm to turn on',
  description: 'Whether the page of a linked device may answer a request of an agent session that waits for you (Deny, Allow once).',
});
pageOnly('security.password', 'access', 'Sign-in', 'Settings, Account and security', { scope: 'device' });
pageOnly('security.authenticator', 'authenticator', 'Authenticator', 'Settings, Account and security', { scope: 'device' });
pageOnly('security.passkeys', 'passkeys', 'Passkeys', 'Settings, Account and security', { scope: 'device' });
pageOnly('security.devices', 'access-devices', 'Devices and sign-ins', 'Settings, Account and security', { scope: 'device' });
pageOnly('security.cli-tokens', 'cli-tokens', 'CLI tokens', 'Settings, Account and security', { scope: 'device' });

// ---- Phone and Mac apps ----
pageOnly('apps.mac-app', 'mac-app', 'Mac app', 'Settings, Phone and Mac apps', { scope: 'device' });
pageOnly('apps.iphone-app', 'iphone-app', 'iPhone app', 'Settings, Phone and Mac apps (pairing code)', { scope: 'device' });
pageOnly('apps.android-app', 'android-app', 'Android app', 'Settings, Phone and Mac apps (pairing code)', { scope: 'device' });

// ---- Apps: on or off and pinned, one of each per app of the registry that can be turned off or pinned ----
// Turning on an app that lets sessions reach outside, or the private network, is asked about.
const APP_ON_LEVELS = { browser: whenOn, mail: whenOn, mesh: 'confirm' };
for (const app of require('./apps-registry.mjs').REGISTRY.filter(item => item.kind === 'app')) {
  const one = answer => ((answer && answer.apps) || []).find(item => item.id === app.id);
  // A part of the Mac app only: its switch is kept by that app, in its own menu.
  if (app.platforms.every(name => name === 'mac')) pageOnly(`app.${app.id}`, 'plugin-market', `${app.title} app`, 'the Mac app\u2019s menu bar menu, Screenshot Tools', { scope: 'device' });
  else if (app.canDisable) add({
    id: `app.${app.id}`, part: 'plugin-market', title: `${app.title} app`, type: 'boolean', level: APP_ON_LEVELS[app.id] || 'normal', app: app.id,
    ...(app.id === 'mesh' ? { rule: 'confirm: it starts or stops the private network' } : APP_ON_LEVELS[app.id] ? { rule: 'confirm to turn on' } : {}),
    description: app.summary, default: app.default === 'on',
    read: { path: '/apps', pick: answer => { const item = one(answer); return item ? item.on : null; } },
    write: value => send('PUT', `/apps/${app.id}`, { on: value }),
  });
  if (app.pinnable) add({
    id: `app.${app.id}.pinned`, part: 'plugin-market', title: `${app.title} pinned`, type: 'boolean', app: app.id,
    description: `Whether ${app.title} is pinned: on a computer every app that is on is on the rail and pinned ones come first; the phone bar shows the first pin.`,
    read: { path: '/apps', pick: answer => { const item = one(answer); return item ? item.pinned : null; } },
    write: value => send('PUT', `/apps/${app.id}`, { pinned: value }),
  });
}
add({
  id: 'browser.default', part: 'browser-app-default', title: 'Agent sessions use', type: 'text', scope: 'device',
  description: 'Which browser a session uses: extension, app (T-Browser), linked:<computer’s instance id> (T-Browser on a linked computer), or empty for the newest one of this computer that connected.',
  read: { path: '/browser-ext', pick: answer => (answer.default_computer ? `linked:${answer.default_computer.instance_id}` : answer.default_kind || '') },
  write: value => send('PUT', '/browser-ext/default', String(value).startsWith('linked:') ? { default: 'linked', computer: String(value).slice(7) } : { default: value || null }),
});
pageOnly('browser.remote-access', 'browser-app-remote', 'Let my other computers use this browser', 'Settings, Browser, Other computers, on this computer’s own page', {
  scope: 'device', type: 'boolean', read: { path: '/browser-ext', pick: answer => Boolean(answer.remote_access && answer.remote_access.enabled) },
});
pageOnly('browser.paired', 'browser-ext', 'Paired browsers', 'Settings, Browser (pairing code)', {
  scope: 'device', read: { path: '/browser-ext', pick: answer => (answer.browsers || []).map(item => ({ name: item.name, online: item.online })) },
});
toggle('mail.enabled', 'mail-accounts', 'Mail', '/mail/enabled', { level: whenOn, rule: 'confirm to turn on', read: field('/mail/status', 'enabled') });
pageOnly('mail.accounts', 'mail-accounts', 'Mailboxes', 'Settings, Mail', {
  read: { path: '/mail/status', pick: answer => (answer.accounts || []).map(item => ({ address: item.email || item.address || item.name, password: 'set' })) },
});
pageOnly('news.feeds', 'news-feeds', 'News feeds', 'Settings, News');
toggle('learn.enabled', 'learn-enabled', 'English learning', '/learn/enabled', {});
for (const [suffix, key, title, type, more] of [
  ['collect', 'collect', 'Collect words from translations', 'boolean', {}],
  ['daily-goal', 'daily_goal', 'Daily goal', 'integer', { min: 1, max: 200 }],
  ['starter', 'starter', 'Starter list', 'text', {}],
  ['retention', 'desired_retention', 'Desired retention', 'enum', { values: [0.85, 0.9, 0.95] }],
]) add({
  id: `learn.${suffix}`, part: 'learn-settings', title, type, ...more,
  read: field('/learn/settings', key), write: value => send('PUT', '/learn/settings', { [key]: value }),
});
// "English learning mode" of the Claude chat view (docs/design/claude-chat-page.md): a key of the shared page state.
add({
  id: 'learn.english-mode', part: 'learn-settings', title: 'English learning mode', type: 'boolean',
  description: 'In a Claude chat, the newest reply is marked for reading and what the person sends is checked (a Chinese message is said in English); each costs a model call.',
  read: { path: '/page-state', pick: answer => Boolean(answer.keys) && answer.keys['h5-learn-mode'] === '1' },
  write: value => send('PUT', '/page-state', { keys: { 'h5-learn-mode': value ? '1' : '0' } }),
});
toggle('usage.record-buttons', 'usage-record', 'Record button use', '/ui-events/settings', {});
toggle('usage.record-time', 'usage-time-record', 'Record time', '/usage-time/settings', { key: 'usage_time_record' });
toggle('usage.weekly-digest', 'usage-digest', 'Write a weekly digest', '/usage-time/settings', { key: 'usage_memories_digest' });
add({
  id: 'engine-proxy.enabled', part: 'engine-proxy', title: 'Use the proxy for this engine and its terminals', type: 'boolean', scope: 'device', level: 'confirm',
  read: field('/vpn/engine-core', 'proxy.enabled'), write: value => send('PUT', '/vpn/engine-core', { proxy_enabled: value }),
});
add({
  id: 'private-network.proxy-port', part: 'mesh', title: 'Private network proxy port', type: 'integer', min: 1024, max: 65535, scope: 'device', level: 'confirm',
  read: field('/mesh', 'self.proxyPort'), write: value => send('PUT', '/mesh', { proxy_port: value }),
});
add({
  id: 'private-network.routes', part: 'mesh', title: 'Home networks reachable through this computer', type: 'list', scope: 'device', level: 'confirm',
  read: field('/mesh', 'self.gatewayRoutes'), write: value => send('PUT', '/mesh', { gateway_routes: value }),
});
// The device of a name; several of one name are not guessed between.
const clipboardDevice = (answer, name) => {
  const found = (answer.devices || []).filter(item => item.name === name);
  if (found.length === 1) return found[0];
  throw Object.assign(new Error(found.length ? `Several devices are called ${name}: change it on the page` : `There is no device called ${name}`),
    { code: found.length ? 'DEVICE_AMBIGUOUS' : 'DEVICE_UNKNOWN', statusCode: found.length ? 409 : 404 });
};
add({
  id: 'clipboard.share', part: 'clipboard', title: 'Shared clipboard per device', type: 'map', description: 'One entry per device: { "<device name>": true | false }.',
  level: (old, next) => (Object.keys(next).some(name => next[name] === true && (old || {})[name] !== true) ? 'confirm' : 'normal'),
  rule: 'confirm when a device starts sharing',
  // The entry of another device changes another machine: only a session of the main engine, as with --engine.
  managesOthers: (value, answer) => Object.keys(value).some(name => !clipboardDevice(answer, name).self),
  read: { path: '/clipboard/devices', pick: answer => Object.fromEntries((answer.devices || []).filter(item => typeof item.share === 'boolean').map(item => [item.name, item.share])) },
  write: (value, answer) => Object.entries(value).map(([name, share]) => ({ method: 'PUT', path: `/clipboard/devices/${clipboardDevice(answer, name).instance_id}`, body: { share } })),
});

// ---- Editor ----
// Two choices of the shared page state (scripts/h5-shell/EditorSettings.jsx).
for (const [id, key, title] of [['editor.auto-save', 'h5-editor-autosave', 'Editor: save automatically'], ['editor.word-wrap', 'h5-editor-wrap', 'Editor: word wrap']]) {
  add({
    id, part: 'editor', title, type: 'boolean',
    read: { path: '/page-state', pick: answer => Boolean(answer.keys) && answer.keys[key] === true },
    write: value => send('PUT', '/page-state', { keys: { [key]: value } }),
  });
}

// ---- Apps and plugins ----
pageOnly('plugins.installed', 'plugin-market', 'Installed plugins', 'Settings, Apps and plugins', {
  read: { path: '/plugin-market/installed', pick: answer => Object.entries(answer.plugins || {}).filter(([, item]) => item.installed !== false).map(([name]) => name) },
});
pageOnly('plugins.listeners', 'listeners', 'Claude listener hooks', 'Settings, Apps and plugins', {});
add({
  id: 'widget.language', part: 'widget-language', title: 'Language of the desktop window and notices', type: 'enum', values: ['en', 'zh'],
  read: field('/attention/widget/settings', 'language'), write: value => send('PUT', '/attention/widget/settings', { language: value }),
});
for (const [suffix, key, title, type] of [['enabled', 'enabled', 'Desktop window', 'boolean'], ['dim-when-idle', 'dim_when_idle', 'Dim the window when idle', 'boolean'], ['show-activity', 'show_activity', 'Show activity in the window', 'boolean'], ['line-pass-through', 'line_pass_through', 'Clicks pass through the line', 'boolean'], ['clip-bubble', 'clip_bubble', 'Show copies at the edge line', 'boolean'], ['clip-history', 'clip_history', 'Clipboard history with Shift+Command+V', 'boolean']]) add({
  id: `widget.${suffix}`, part: 'widget-enabled', title, type, scope: 'device', device: true,
  read: field('/attention/widget/settings', key), write: value => send('PUT', '/attention/widget/settings', { [key]: value }),
});

// ---- Advanced ----
add({
  id: 'connection.public-address', part: 'public-address', title: 'Public address', type: 'text', scope: 'device', device: true, level: 'confirm',
  read: field('/public-address/settings', 'address'), write: value => send('PUT', '/public-address/settings', { address: value }),
});
pageOnly('connection.one-way', 'advanced', 'One-way connections and tokens', 'Settings, Connection details, Advanced', { scope: 'device' });
pageOnly('connection.connect', 'connect', 'Connect a remote engine', 'Settings, Connection details (pairing code)', { scope: 'device' });
pageOnly('connection.remote-access', 'remote', 'Let other clients connect to this one', 'Settings, Connection details (pairing codes and tokens)', { scope: 'device' });

// The parts of the Settings pages that have no entry, with the reason. Every id of PARTS has an entry or a line here (test/settings-registry.test.js).
const EXEMPT = Object.freeze({
  'agent-skills': 'a status with Install buttons; which skills are installed is skills.*',
  input: 'turning the keyboard on, choosing it, and word sync, export and import of its learned words are for the person, on the phone or the Mac',
  'browser-skill': 'the same choice as skills.browser',
  'browser-workflows': 'saved browser steps, not a setting (tcli browser workflow)',
  'browser-sites': 'the site library, not a setting (tcli site)',
  'browser-app': 'the pairing state of T-Browser; pairing is done on the page. Its own settings (such as "Send diagnostic information") are on tagent-browser://settings and kept in the browser, so no server can change them',
  'browser-phone': 'T-Browser is turned on, opened and made the default on the phone; agents use tcli phone config (browser.on). Its switch "Sync bookmarks with T-Agent" is in the browser’s own settings on the phone; removing a phone from the list is the person’s',
  'browser-app-profile': 'shows the profile folder and where the app is installed from; nothing to change',
  'key-haptics': 'kept in this browser only, so no server can change it',
  reminders: 'kept in this browser only, so no server can change it',
  'mouse-handle': 'kept in this browser, per device',
  'settings-sync': 'a status line with Sync now; nothing to choose',
  'device-plugins': 'the state of plugins on a device; installing and removing is done on the page',
  'usage-time': 'the Time view, not a setting',
  'usage-memories': 'the Memories view, not a setting',
  'usage-top': 'a view of the recorded data',
  'usage-unused': 'a view of the recorded data',
  'usage-store': 'a view of the recorded data',
  environment: 'a read-only table of tools',
  'version-info': 'the version and its check (tcli system)',
  'agent-history': 'the record of changes by agent sessions itself (tcli settings history)',
});

const byId = new Map();
for (const entry of entries) {
  if (byId.has(entry.id)) throw new Error(`The setting ${entry.id} is declared twice`);
  if (!entry.read && entry.level !== 'page') throw new Error(`The setting ${entry.id} has no read`);
  if (entry.level !== 'page' && !entry.write) throw new Error(`The setting ${entry.id} has no write`);
  byId.set(entry.id, Object.freeze(entry));
}
const SETTINGS = Object.freeze([...byId.values()]);

const levelOf = (entry, old, next) => (typeof entry.level === 'function' ? entry.level(old, next) : entry.level);
// The level as words for the list and the docs.
const levelText = entry => (typeof entry.level === 'function' ? `normal or confirm (${entry.rule})` : entry.level);

// The value of the given text or JSON for an entry: throws { code: 'INVALID_VALUE' }. The message never repeats the given value.
function parseValue(entry, given, { json = false } = {}) {
  const invalid = text => { throw Object.assign(new Error(text), { code: 'INVALID_VALUE', statusCode: 400 }); };
  let value = given;
  if (!json && typeof given === 'string') {
    if (entry.type === 'boolean') {
      const word = given.trim().toLowerCase();
      value = ['on', 'true', 'yes', '1'].includes(word) ? true : ['off', 'false', 'no', '0'].includes(word) ? false : invalid('The value must be on or off');
    } else if (entry.type === 'integer') value = /^-?\d+$/.test(given.trim()) ? Number(given) : invalid('The value must be a whole number');
    else if (entry.type === 'list' || entry.type === 'object' || entry.type === 'map') {
      try { value = JSON.parse(given); } catch { invalid('The value must be JSON (use --json-value)'); }
    } else if (entry.type === 'enum' && typeof entry.values[0] === 'number') value = Number(given);
  }
  if (entry.type === 'boolean' && typeof value !== 'boolean') invalid('The value must be on or off');
  if (entry.type === 'integer' && (!Number.isInteger(value) || value < (entry.min ?? -Infinity) || value > (entry.max ?? Infinity))) invalid(`The value must be a whole number${entry.min !== undefined ? ` from ${entry.min} to ${entry.max}` : ''}`);
  if (entry.type === 'text' && (typeof value !== 'string' || value.length > 64 * 1024)) invalid('The value must be text');
  if (entry.type === 'enum' && !entry.values.includes(value)) invalid(`The value must be one of: ${entry.values.map(item => (item === '' ? '"" (not set)' : item)).join(', ')}`);
  if (entry.type === 'list' && (!Array.isArray(value) || value.length > 200)) invalid('The value must be a JSON list');
  if ((entry.type === 'object' || entry.type === 'map') && (!value || typeof value !== 'object' || Array.isArray(value))) invalid('The value must be a JSON object');
  if (entry.type === 'map' && Object.values(value).some(item => typeof item !== 'boolean')) invalid('Every value of the object must be true or false');
  return value;
}

module.exports = { LEVELS, SETTINGS, EXEMPT, findSetting: id => byId.get(String(id)) || null, levelOf, levelText, parseValue };
