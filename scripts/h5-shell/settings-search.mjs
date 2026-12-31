// Find a setting ("Find a setting" in docs/design/page-files-and-settings.md): the search field at the top of the Settings home. It reads the title and the
// hint text of every part of the page (PARTS of settings-tabs.mjs gives each one's group and scope) in every tab, plus a short keyword list where the title
// alone is not enough ("passkey", "2FA", "OSS", "bucket", "microphone"), in English and, with the Chinese interface language, in Chinese (`t`
// translates the title, the hint and the keywords; the English words always match too). Pure functions, no React.
import { groupInfo } from './settings-target.mjs';
import { PARTS, groupHasTabs, tabForTarget, tabEntries } from './settings-tabs.mjs';
import { pageTitle } from './plugin-catalog.mjs';

// The words of every part: `title` (the heading of its card, or of its switch), `hint` (a line of its text; an existing UI text, so it has a Chinese
// entry), `keywords` (English words people may type instead of the title). Every id of PARTS has one (test/settings-search.test.js).
export const PART_INFO = {
  workdir: { title: 'Working directory', hint: 'Root directory for md files of new tasks; created if missing. Clear it to restore the default.', keywords: ['folder', 'path', 'new task'] },
  cos: { title: 'Tencent Cloud COS', hint: 'Links are private and valid for 24 hours; the public address is only for buckets that allow public reads. Images up to 10 MiB open in the browser; other files up to 100 MiB download under their own name. Files go from the browser straight to COS, so the bucket needs a CORS rule that allows POST, with all headers, from this page’s address. If the bucket has hotlink protection (a Referer whitelist), add this page’s address to it as well. Use the SecretId and SecretKey of a sub-account that may read, write and delete objects in this bucket.', keywords: ['COS', 'Tencent', 'bucket', 'SecretId', 'SecretKey', 'region', 'CORS', 'upload', 'image and file upload'] },
  oss: { title: 'Alibaba Cloud OSS', hint: 'Links are private and valid for 24 hours; the public address is only for buckets that allow public reads. Images up to 10 MiB open in the browser; other files up to 100 MiB download under their own name. Files go from the browser straight to OSS, so the bucket needs a CORS rule that allows POST from this page’s address. If the bucket has hotlink protection (a Referer whitelist), add this page’s address to it as well.', keywords: ['OSS', 'Alibaba', 'bucket', 'AccessKey', 'region', 'CORS', 'tcli', 'upload', 'image and file upload'] },
  bailian: { title: 'Bailian', hint: 'Used by the Bailian voice of English learning and by voice input. The key and the workspace must belong to the region chosen here.', keywords: ['Alibaba Cloud', 'Model Studio', 'DashScope', 'API key', 'workspace', 'voice', 'region', 'Learn'] },
  deepseek: { title: 'DeepSeek', hint: 'Where Claude sessions send their requests. Choose it in New session, or switch a running session from its More menu.', keywords: ['API key', 'model', 'Claude Code', 'backend', 'provider', 'Anthropic'] },
  glm: { title: 'GLM', hint: 'Where Claude sessions send their requests. Choose it in New session, or switch a running session from its More menu.', keywords: ['Zhipu', 'API key', 'Coding Plan', 'model', 'region', 'Claude Code', 'backend', 'provider'] },
  'linked-answers': { title: 'Accept answers to requests from linked devices', hint: 'A request of an agent session that waits for you can also be answered on the page of a linked device.', keywords: ['allow', 'deny', 'approval', 'linked device'] },
  'restart-continue': { title: 'Continue interrupted sessions after a restart', hint: 'A turn cut off by a restart is continued. Sessions waiting for your answer are not.', keywords: ['restart', 'resume', 'interrupted', 'crash', 'update', 'continue'] },
  'agent-skills-wanted': { title: 'Skills on every device', hint: 'Turned-on skills are installed on every linked device; turned-off ones are removed.', keywords: ['skill', 'Claude', 'tcli', 't-attention', 'browser', 'install'] },
  'agent-skills': { title: 'Agent skills', keywords: ['skill', 'Claude', 'tcli', 't-attention'] },
  'claude-code': { title: 'Claude Code', hint: 'T-Agent can keep its own copy of Claude Code, so every session starts the version it was checked with.', keywords: ['Claude', 'Claude Code', 'update'] },
  'claude-chat-limit': { title: 'Claude chat processes at once', hint: 'How many chat sessions may keep a Claude process running at once (each takes several hundred MB). Idle ones end first.', keywords: ['Chat sessions', 'Claude', 'Claude chat', 'process', 'limit', 'memory'] },
  'browser-ext': { title: 'Browser extension', keywords: ['Chrome', 'tcli browser', 'extension', 'pair', 'pairing', 'this device'] },
  'agent-config': { title: 'Defaults for new sessions', hint: 'What a new Claude session starts with. A session you resume keeps what it had. \u201cClaude Code\u2019s default\u201d passes nothing, so Claude Code decides.', keywords: ['model', 'Fable', 'Opus', 'Sonnet', 'Haiku', 'Claude Code', 'thinking effort', 'approval level', 'permission mode', 'plan mode', 'new session'] },
  'browser-phone': { title: 'T-Browser on Android', keywords: ['Android', 'phone', 'browser', 'default browser', 'T-Browser'] },
  'browser-app': { title: 'T-Browser', keywords: ['browser app', 'Electron', 'pair', 'pairing', 'code', 'this computer', 'tcli browser'] },
  'browser-app-default': { title: 'Agent sessions use', keywords: ['default browser', 'extension', 'T-Browser', 'newest', 'tcli browser', 'this computer'] },
  'browser-app-remote': { title: 'Other computers', keywords: ['linked computer', 'remote browser', 'T-Browser', 'Let my other computers use this browser', 'tcli browser', 'this computer'] },
  'browser-app-profile': { title: 'T-Browser data', keywords: ['profile', 'cookies', 'history', 'bookmarks', 'this computer'] },
  'browser-skill': { title: 'Browser skill', keywords: ['skill', 'Claude', 'tcli browser', 'browser', 'install'] },
  'browser-workflows': { title: 'Browser workflows', keywords: ['workflow', 'recording', 'tcli browser workflow', 'browser'] },
  'browser-sites': { title: 'Site library', keywords: ['site', 'website', 'tcli site', 'browser'] },
  voice: { title: 'Voice input', hint: 'Applies at once on this device, without Save. When off, the microphone buttons are hidden and the microphone is not used.', keywords: ['voice', 'microphone', 'speech', 'dictation', 'Alibaba Cloud', 'DashScope', 'hot words', 'noise', 'Start delay', 'Stay ready after speaking', 'Keep the microphone ready'] },
  translate: { title: 'Translation', hint: 'The key of each provider is typed once, in its own group, stored encrypted and never sent to the browser. The selected provider is used after saving. Only input with Chinese is translated; terminals on remote engines work too.', keywords: ['translate', 'API key', 'provider', 'endpoint', 'model'] },
  'key-haptics': { title: 'Vibration on key taps', keywords: ['haptic', 'vibrate', 'keyboard', 'keys'] },
  'main-engine': { title: 'Main engine', hint: 'The engine that holds the shared settings. They are changed on it and sent to every engine.', keywords: ['primary engine', 'shared settings', 'which engine', 'linked devices'] },
  'settings-sync': { title: 'Settings sync', keywords: ['sync', 'shared', 'copy settings', 'linked devices'] },
  'task-list-devices': { title: 'Show in task list', hint: 'One choice for all linked devices.', keywords: ['hide device', 'visible', 'task list'] },
  'device-info': { title: 'Device name and version', keywords: ['rename', 'name', 'version', 'update', 'restart', 'company computer', 'device'] },
  'mac-app': { title: 'Mac app', keywords: ['macOS', 'app', 'menu bar'] },
  'iphone-app': { title: 'iPhone app', keywords: ['iOS', 'phone', 'app', 'pairing', 'QR code', 'scan'] },
  'android-app': { title: 'Android app', hint: 'VPN subscription and skip-ad rules: edit this in the Android app: Settings › VPN / Skip ads.', keywords: ['Android', 'phone', 'app', 'APK', 'download', 'install', 'pairing', 'QR code', 'scan', 'subscription', 'Clash', 'splash ad', 'LiTiaotiao'] },
  'engine-name': { title: 'Devices', hint: 'Linked devices see and operate each other’s tasks, terminals and sessions.', keywords: ['device list', 'rename', 'engine', 'restart', 'company computer', 'update'] },
  link: { title: 'Link a device', hint: 'Linked devices see and operate each other’s tasks, terminals and sessions.', keywords: ['pair', 'join', 'code', 'address', 'connect two devices'] },
  'peer-fs': { title: 'Sessions can read files on linked devices', keywords: ['file access', 'peer', 'read files'] },
  'engine-exec': { title: 'Let the main engine run commands here', keywords: ['run commands', 'ssh', 'scp', 'remote command', 'copy files', 'main engine', 'recent runs'] },
  'sign-in': { title: 'Accept sign-in from linked devices', keywords: ['sign in', 'login', 'hand-over', 'code'] },
  'public-address': { title: 'Public address', hint: 'The address links use when you reach T-Agent through a reverse proxy.', keywords: ['proxy', 'reverse proxy', 'domain', 'url', 'nginx', 'origin'] },
  'shared-rules': { title: 'Shared rules', hint: 'Claude rules for every linked device.', keywords: ['rules', 'CLAUDE.md', 'Claude', 'sync'] },
  advanced: { title: 'One-way connections', keywords: ['one-way', 'remote', 'connect'] },
  environment: { title: 'Environment', keywords: ['tools', 'versions', 'node', 'compare machines'] },
  connect: { title: 'Connect a remote engine', hint: 'Enter the other client’s address and a pairing code made there under “Let other clients connect to this one”. Only this side sees the other.', keywords: ['pairing code', 'token', 'remote', 'one-way'] },
  remote: { title: 'Let other clients connect to this one', keywords: ['pairing', 'token', 'remote access', 'revoke'] },
  'attention-start': { title: 'Open at start', keywords: ['T-Attention', 'The last session'] },
  'attention-guide': { title: 'Setup guide', keywords: ['guide', 'first run', 'T-Attention'] },
  'mouse-handle': { title: 'Mouse handle', keywords: ['Show the mouse handle', 'Long press shows all actions', 'Fade when idle', 'Mouse ball sends the mouse to programs'] },
  reminders: { title: 'Reminders on this device', keywords: ['sound', 'notification', 'alert', 'bell'] },
  'agent-history': { title: 'Changes by agent sessions', keywords: ['tcli', 'undo', 'history'] },
  listeners: { title: 'Claude listener', keywords: ['hooks', 'Claude hooks', 'plugin', 'T-Attention', 'listeners'] },
  'plugin-market': { title: 'Apps and plugins', hint: 'Turn apps on or off and install plugins, on every device.', keywords: ['Manage apps', 'Plugin market', 'Plugins', 'apps', 'market', 'install', 'turn off', 'turn on', 'remove', 'marketplace', 'VS Code'] },
  'device-plugins': { title: 'Plugins on this device', keywords: ['plugin', 'installed', 'failed', 'market'] },
  'mail-accounts': { title: 'Mailboxes', hint: 'Read your mailboxes in T-Agent and, through tcli mail, in agent sessions.', keywords: ['mail', 'email', 'inbox', 'QQ', '163', 'Gmail', 'IMAP', 'authorization code', 'app password', 'tcli mail'] },
  'news-feeds': { title: 'Feeds', hint: 'The news feeds you follow.', keywords: ['news', 'RSS', 'Atom', 'feed', 'subscribe', 'reader'] },
  'learn-settings': { title: 'Learn settings', keywords: ['level', 'review plan', 'coach', 'voice', 'English learning', 'study', 'study with the handle', 'spell', 'spelling', 'handle', 'mouse handle', 'bubble', 'wait', 'waiting'] },
  'learn-enabled': { title: 'English learning', hint: 'Show Learn and its reminders on every device. Your progress is kept when it is off.', keywords: ['learn', 'english', 'plugin', 'reminders', 'switch'] },
  'notifier-plugins': { title: 'Notifiers', keywords: ['notify', 'message', 'push', 'plugin'] },
  telegram: { title: 'Telegram', keywords: ['bot', 'chat', 'call', 'notify', 'login'] },
  'notify-rules': { title: 'When to tell me', keywords: ['notify', 'message', 'call', 'rules', 'Rules for all notifiers'] },
  'attention-calm': { title: 'Staying calm', keywords: ['quiet hours', 'delay', 'limit', 'Updates from agents'] },
  'widget-enabled': { title: 'Show the desktop window', keywords: ['widget', 'floating window', 'Mac', 'desktop'] },
  'widget-language': { title: 'Window language', keywords: ['widget', 'language', 'desktop window'] },
  'attention-summary': { title: 'AI summary', keywords: ['summary', 'model', 'translate', 'T-Attention'] },
  'cli-tokens': { title: 'CLI tokens', keywords: ['token', 't-attention command', 'revoke', 'API'] },
  access: { title: 'Access mode', keywords: ['local only', 'authenticator', 'external access', 'code', 'security'] },
  authenticator: { title: 'Authenticator', keywords: ['2FA', 'two-factor', 'TOTP', 'code', 'recovery codes', 'replace'] },
  passkeys: { title: 'Passkeys', keywords: ['passkey', 'Face ID', 'Touch ID', 'WebAuthn', 'security key', 'sign in'] },
  'access-devices': { title: 'Devices and sign-ins', keywords: ['access log', 'sessions', 'logins', 'IP address', 'security', 'tcli', 'terminal token', 'authorization failures'] },
  'access-alerts': { title: 'Alert me about new devices', hint: 'A T-Attention task asks you when a new device signs in, a known device signs in from a far address, or a code is entered wrong 5 times in 10 minutes. At most one alert per device per hour.', keywords: ['new device', 'security', 'alert'] },
  'usage-record': { title: 'Record button use', hint: 'Records which button was pressed, where, and when. Never what you type, task names or terminal text. Nothing is sent to any outside service.', keywords: ['usage', 'buttons', 'privacy', 'statistics'] },
  'usage-top': { title: 'Most used · last 30 days', keywords: ['buttons', 'usage', 'statistics'] },
  'usage-unused': { title: 'Not used in 30 days', keywords: ['buttons', 'unused'] },
  'usage-store': { title: 'Data', keywords: ['export', 'delete', 'usage data', 'storage'] },
  'usage-time': { title: 'Time', keywords: ['time spent', 'hours', 'chart', 'usage'] },
  'usage-time-record': { title: 'Record time', hint: 'Kept per day for 2 years, on your own machines.', keywords: ['time', 'tracking', 'privacy'] },
  'usage-memories': { title: 'Memories', keywords: ['notes', 'remember', 'search memories', 'events'] },
  'version-info': { title: 'Version and updates', hint: 'The version of this service and a check for a newer one.', keywords: ['version', 'update'] },
  'engine-proxy': { title: 'Engine proxy', hint: 'Use the proxy for this engine and its terminals', keywords: ['proxy', 'mihomo', 'Clash', 'VPN', 'terminal', 'traffic'] },
  clipboard: { title: 'Shared clipboard', hint: 'What you copy on one device is on the others', keywords: ['clipboard', 'copy', 'paste', 'pasteboard', 'universal clipboard', 'share'] },
  input: { title: 'Keyboard', hint: 'T-Input, the input method', keywords: ['keyboard', 'input method', 'pinyin', 'T-Input', 'IME', 'typing'] },
  editor: { title: 'Editor', hint: 'Save automatically and word wrap', keywords: ['editor', 'files', 'code', 'auto save', 'autosave', 'word wrap'] },
  mesh: { title: 'Private network', hint: 'Reach this computer and your home network from your other devices', keywords: ['mesh', 'WireGuard', 'VPN', 'home network', 'LAN', 'gateway', 'hub'] },
  'usage-digest': { title: 'Write a weekly digest', keywords: ['summary', 'week', 'translation service'] },
};

const plain = text => text;
// The place of a part as a result names it: its group (a row of the Settings home, or the app whose page holds it), and for a part of a plugin's page "Apps and plugins ›
// <plugin>". A page named like its group (T-Attention, an app) is said once.
const placeOf = (id, t) => {
  const page = PARTS[id][2];
  const info = groupInfo(PARTS[id][0]);
  const group = t(info ? info.title : '');
  const title = page ? pageTitle(page, { t }).text : '';
  return title && title !== group ? `${group} › ${title}` : group;
};
const fold = text => String(text || '').toLowerCase().normalize('NFKC');

// The words of a part, as they are searched: the translated title, hint, keywords and group title, and the English ones (the Chinese interface also finds
// "passkey"). Title words count most, then keywords, then the hint and the group.
function fieldsOf(id, t) {
  const info = PART_INFO[id];
  const english = [info.title, info.hint || '', ...(info.keywords || []), placeOf(id, plain)];
  const shown = [t(info.title), info.hint ? t(info.hint) : '', ...(info.keywords || []).map(word => t(word)), placeOf(id, t)];
  const both = (index, weight) => ({ text: fold(`${english[index]}\n${shown[index]}`), weight });
  return [both(0, 8), ...(info.keywords || []).map((_, index) => both(index + 2, 5)), both(1, 2), both(english.length - 1, 1)];
}

// The tokens of a query: lower case, split at spaces; every token must be found.
export const queryTokens = query => fold(query).split(/\s+/).filter(Boolean);

// How well a part fits the tokens: 0 when one token is nowhere in it; else the sum over tokens of the best field's weight (a match at the start of a word
// in the title counts a little more).
function scoreOf(id, tokens, t) {
  const fields = fieldsOf(id, t);
  let total = 0;
  for (const token of tokens) {
    let best = 0;
    fields.forEach((field, index) => {
      const at = field.text.indexOf(token);
      if (at < 0) return;
      const wordStart = at === 0 || /[^a-z0-9]/.test(field.text[at - 1]);
      best = Math.max(best, field.weight + (wordStart ? 1 : 0) + (index === 0 && at === 0 ? 1 : 0));
    });
    if (!best) return 0;
    total += best;
  }
  return total;
}

// The title cut into pieces, with the pieces the query matches marked: [{ text, hit }].
export function highlight(text, tokens) {
  const lower = fold(text);
  const mark = new Array(text.length).fill(false);
  for (const token of tokens) {
    let from = 0;
    for (;;) {
      const at = lower.indexOf(token, from);
      if (at < 0) break;
      for (let index = at; index < at + token.length && index < mark.length; index += 1) mark[index] = true;
      from = at + token.length;
    }
  }
  const pieces = [];
  for (let index = 0; index < text.length; index += 1) {
    const last = pieces[pieces.length - 1];
    if (last && last.hit === mark[index]) last.text += text[index]; else pieces.push({ text: text[index], hit: mark[index] });
  }
  return pieces;
}

// The results for a query, best first (equal scores keep the order of the page: group by group, as PARTS lists them). `tab`: the tab shown now (null without
// tabs); `shared`: there is a Shared tab; `devices` and `localName` name the tab of a result ("Shared", this device's engine name). Each result:
// { id, title (translated), pieces (for the highlight), group, groupTitle (with the plugin's page: "Apps and plugins › Browser"), section, page (the
// plugin page it opens, '' for none), tab (the tab it opens, null without tabs), tabLabel ('' without tabs) }.
export function searchSettings(query, { t = plain, tab = null, shared = true, devices = [], localName = '' } = {}) {
  const tokens = queryTokens(query);
  if (!tokens.length) return [];
  const labels = new Map(tabEntries(devices, { localName, t, shared }).map(entry => [entry.value, entry.label]));
  const found = [];
  Object.keys(PARTS).forEach((id, order) => {
    if (!Object.hasOwn(PART_INFO, id)) return;
    const score = scoreOf(id, tokens, t);
    if (!score) return;
    const group = PARTS[id][0];
    const opens = tabForTarget({ group, section: id, page: PARTS[id][2] || '' }, tab, { shared });
    const title = t(PART_INFO[id].title);
    found.push({ score, order, id, title, pieces: highlight(title, tokens), group, groupTitle: placeOf(id, t), section: id, page: PARTS[id][2] || '', tab: opens, tabLabel: opens === null || !groupHasTabs(group) ? '' : labels.get(opens) || '' });
  });
  found.sort((a, b) => b.score - a.score || a.order - b.order);
  return found.map(({ score, order, ...result }) => result);
}
