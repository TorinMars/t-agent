const saved = await chrome.storage.local.get(['server_url', 'name']);
const server = document.querySelector('#server'),
  name = document.querySelector('#name'),
  status = document.querySelector('#status');
server.value = saved.server_url || 'http://127.0.0.1:3000';
name.value = saved.name || `Chrome on ${navigator.platform}`;
status.textContent = (await chrome.runtime.sendMessage({
  type: 'status'
})).status;
document.querySelector('#pair').addEventListener('submit', async e => {
  e.preventDefault();
  const button = e.target.querySelector('button');
  button.disabled = true;
  try {
    const base = new URL(server.value);
    if (!['http:', 'https:'].includes(base.protocol) || !['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname) || base.username || base.password) throw new Error('Use a loopback HTTP or HTTPS server URL');
    const response = await fetch(new URL('/api/browser-ext/pair', base), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        code: document.querySelector('#code').value.trim(),
        name: name.value,
        version: chrome.runtime.getManifest?.().version || null, // the version in manifest.json
        user_agent: navigator.userAgent
      })
    });
    if (!response.ok) throw new Error(response.status === 400 ? 'PAIR_CODE_INVALID' : 'Pairing failed');
    const data = await response.json();
    if (!data.token?.startsWith('tab_')) throw new Error('Invalid pairing response');
    await chrome.storage.local.set({
      server_url: base.origin,
      name: name.value,
      token: data.token,
      browser_id: data.browser_id,
      server_name: data.server_name
    });
    document.querySelector('#code').value = '';
    status.textContent = 'Paired';
  } catch (error) {
    status.textContent = error.message;
  } finally {
    button.disabled = false;
  }
});

// The Stop shortcut (command `stop-session`): shown as keys, changed on Chrome's own page.
try {
  const command = (await chrome.commands.getAll()).find(c => c.name === 'stop-session');
  const keys = String((command && command.shortcut) || '').split(/[+\s]+/).filter(Boolean);
  const holder = document.querySelector('#keys');
  if (keys.length) keys.forEach(k => { const el = document.createElement('kbd'); el.textContent = k; holder.append(el, ' '); });
  else holder.textContent = 'not set';
} catch { /* commands are not available */ }
document.querySelector('#change').addEventListener('click', () => chrome.tabs.create({ url: 'chrome://extensions/shortcuts' }));

// ---------- Permissions (extension 1.2.0) ----------
// The default mode of a new handover and the saved rules ("The options page: permissions" in docs/design/browser-side-panel.md).
// Every text of a session, a site or a rule goes in with textContent; only this file's own icon paths are written as markup.
const permissions = document.querySelector('#permissions');
const KIND_LABELS = { send: 'Send', submit: 'Submit', delete: 'Delete', pay: 'Pay', upload: 'Upload files', download: 'Download files', script: 'Scripts', dialog: 'Page dialogs' };
const ICONS = {
  globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c3.2 3 3.2 15 0 18M12 3c-3.2 3-3.2 15 0 18"/>',
  trash: '<path d="M4 7h16M9 7V5h6v2M6 7l1 13h10l1-13M10 11v6M14 11v6"/>'
};
function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', 'icon s16');
  svg.innerHTML = ICONS[name] || '';
  return svg;
}
function el(tag, props, ...kids) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props || {})) {
    if (value == null || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key === 'onclick') node.addEventListener('click', value);
    else if (key === 'checked') { if (value) node.checked = true; }
    else if (key === 'disabled') { if (value) node.disabled = true; }
    else node.setAttribute(key, value === true ? '' : String(value));
  }
  const add = kid => {
    if (Array.isArray(kid)) kid.forEach(add);
    else if (kid != null && kid !== false) node.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  };
  kids.forEach(add);
  return node;
}
const kindLabel = kind => {
  const k = String(kind || '');
  return k.startsWith('request:') ? `${k.slice(8).toUpperCase()} requests` : KIND_LABELS[k] || k;
};
const dayLabel = at => (Number.isFinite(Number(at)) ? new Date(Number(at)).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : '');
const siteLabel = key => String(key || '').replace(/^https:\/\//, '');
const errText = res => { const error = res && res.error; return error ? String(typeof error === 'string' ? error : error.message || error).replace(/^[A-Z_]+: /, '') : ''; };
let actionError = '', lastData = null;
async function ask(message) {
  try { return await chrome.runtime.sendMessage(message); } catch { return null; }
}
async function loadRules() {
  const data = await ask({ type: 'options.rules' });
  lastData = data && !data.error && Array.isArray(data.rules) ? data : null;
  renderPermissions(data);
}
function option(value, label, caption, checked) {
  const input = el('input', { type: 'radio', name: 'default-mode', value, 'data-fid': 'default:' + value, checked });
  input.addEventListener('change', () => { if (input.checked) void setDefault(value); });
  return el('label', { class: 'option' }, input, el('span', null, el('span', null, label), el('span', { class: 'caption' }, caption)));
}
function removeButton(label, fid, onclick) {
  return el('button', { type: 'button', class: 'text-danger small', 'aria-label': label, title: label, 'data-fid': fid, onclick }, icon('trash'), 'Remove');
}
function ruleRow(rule) {
  const session = rule.session || {}, name = session.name || 'The session', site = siteLabel(rule.site);
  const kinds = (Array.isArray(rule.kinds) ? rule.kinds : []).map(kindLabel).join(', ');
  return el('tr', rule.live === false ? { class: 'gone' } : null,
    el('td', null, el('span', { class: 'iconrow' }, icon('globe'), el('b', null, site))),
    el('td', null, `${name}${session.task_title ? ' · ' + session.task_title : ''}`, rule.live === false ? el('span', { class: 'chip' }, 'Session closed') : null),
    el('td', null, kinds),
    el('td', null, dayLabel(rule.created_at)),
    el('td', null, removeButton(`Remove the permission for ${name} on ${site}`, 'remove:' + rule.id, () => void removeRule(rule.id))));
}
function freeRow(free) {
  const session = free.session || {}, name = session.name || 'The session', site = String(free.site || '');
  return el('tr', null,
    el('td', null, el('span', { class: 'iconrow' }, icon('globe'), el('b', null, site))),
    el('td', null, `${name}${session.task_title ? ' · ' + session.task_title : ''}`),
    el('td', null, 'Everything on this site'),
    el('td', null, dayLabel(free.since)),
    el('td', null, removeButton(`Remove the permission for ${name} on ${site}`, 'remove-free:' + free.tab_id, () => void removeFree(free.tab_id))));
}
function renderPermissions(data) {
  permissions.replaceChildren(el('h2', null, 'Permissions'));
  if (!data || data.error || !Array.isArray(data.rules)) {
    permissions.append(el('p', { class: 'perm-empty' }, 'Permissions need a connected T-Agent that supports them.'));
    return;
  }
  const mode = data.default_mode === 'free' ? 'free' : 'ask';
  permissions.append(el('div', null,
    el('div', { class: 'field-title' }, 'Default for a new handover'),
    option('ask', 'Ask before risky actions', 'Recommended. You can change it for each handover.', mode === 'ask'),
    option('free', 'Act without asking on the site', 'Crossing to another site still asks.', mode === 'free')),
    el('p', { class: 'perm-sentence' }, 'Saved permissions. Each one belongs to one session and one site.'));
  if (actionError) permissions.append(el('p', { class: 'perm-alert', role: 'alert' }, actionError));
  const rows = (data.rules || []).map(ruleRow).concat((data.free || []).map(freeRow));
  if (!rows.length) permissions.append(el('p', { class: 'perm-empty' }, 'Nothing is saved yet.'));
  else permissions.append(el('div', { class: 'perm-wrap' }, el('table', { class: 'perm' },
    el('thead', null, el('tr', null, el('th', null, 'Site'), el('th', null, 'Session'), el('th', null, 'Allowed without asking'), el('th', null, 'Added'), el('th', null, ''))),
    el('tbody', null, ...rows))));
  permissions.append(el('div', { class: 'perm-foot' },
    el('span', { class: 'hint' }, 'A rule stays until you remove it. When its session is closed it stays listed (greyed) until you remove it.'),
    el('button', { type: 'button', class: 'outline-danger', 'data-fid': 'remove-all', disabled: !rows.length, onclick: () => void removeAll() }, 'Remove all')));
}
async function setDefault(mode) {
  actionError = '';
  actionError = errText(await ask({ type: 'options.default', mode }));
  await loadRules();
}
async function removeRule(id) {
  actionError = '';
  actionError = errText(await ask({ type: 'options.remove', id }));
  await loadRules();
}
async function removeFree(tabId) {
  actionError = '';
  actionError = errText(await ask({ type: 'panel.mode', tab_id: tabId, mode: 'ask' }));
  await loadRules();
}
async function removeAll() {
  actionError = '';
  actionError = errText(await ask({ type: 'options.clear' }));
  for (const free of (lastData && lastData.free) || []) {
    const error = errText(await ask({ type: 'panel.mode', tab_id: free.tab_id, mode: 'ask' }));
    if (!actionError) actionError = error;
  }
  await loadRules();
}
await loadRules();
