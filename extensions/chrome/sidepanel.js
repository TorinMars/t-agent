// The side panel: draws the state the worker posts and sends the person's choices back as messages (section 3.10 of the plan; "Panel states"
// in docs/design/browser-side-panel.md). The panel holds no state of its own except which tab's view is open, the search text and the
// session that is selected. Every piece of text from a page, a step or a session is inserted with textContent, never as HTML.
import { PANEL } from './wire.js';

const app = document.getElementById('app');

// ---------- icons (the 24 grid, 1.5 stroke, outlined; static markup only) ----------
const PATHS = {
  close: '<path d="M6 6l12 12M18 6L6 18"/>', warn: '<path d="M12 4l9 16H3zM12 10v4M12 17v.5"/>', info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8v.5"/>',
  globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c3.2 3 3.2 15 0 18M12 3c-3.2 3-3.2 15 0 18"/>', search: '<circle cx="11" cy="11" r="6"/><path d="M20 20l-4.2-4.2"/>',
  stop: '<rect x="6" y="6" width="12" height="12" rx="2"/>', play: '<path d="M8 5l11 7-11 7z"/>', handover: '<path d="M12 16V4M7.5 8.5L12 4l4.5 4.5M5 13v6h14v-6"/>',
  takeback: '<path d="M9 6L4 11l5 5M4 11h10a6 6 0 0 1 0 8h-3"/>', list: '<path d="M8 6h12M8 12h12M8 18h12M4 6h.5M4 12h.5M4 18h.5"/>',
  terminal: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M7 10l3 2-3 2M12 15h5"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M18.4 5.6l-2.1 2.1M7.7 16.3l-2.1 2.1"/>',
  tab: '<rect x="3" y="6" width="18" height="13" rx="2"/><path d="M3 10h18"/>', back: '<path d="M19 12H5M11 6l-6 6 6 6"/>',
  kbd: '<rect x="3" y="6" width="18" height="12" rx="2"/><path d="M7 10h.5M11 10h.5M15 10h.5M8 14h8"/>', lock: '<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
  spin: '<path d="M12 3a9 9 0 0 1 9 9" stroke-width="2"/><circle cx="12" cy="12" r="9" opacity=".25"/>',
};
function icon(name, size, extra = '') {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', `icon${size ? ' s' + size : ''}${extra ? ' ' + extra : ''}`);
  svg.innerHTML = PATHS[name] || ''; // static path markup of this file, never page text
  return svg;
}

// ---------- tiny DOM builder: strings become text nodes ----------
function h(tag, props, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k === 'onclick') e.addEventListener('click', v);
    else if (k === 'on') for (const [ev, fn] of Object.entries(v)) e.addEventListener(ev, fn);
    else if (k === 'text') e.textContent = v;
    else e.setAttribute(k, v === true ? '' : String(v));
  }
  const add = kid => {
    if (Array.isArray(kid)) kid.forEach(add);
    else if (kid != null && kid !== false) e.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  };
  kids.forEach(add);
  return e;
}

// ---------- state ----------
let state = null, port = null, windowId = null, lastJson = '';
const ui = { list: false, override: null, overrideId: null, search: '', selected: null, error: null, busy: false, asked: false, interrupted: new Set(), tabId: null };

function errText(res) {
  const e = res && res.error;
  if (!e) return null;
  return String(typeof e === 'string' ? e : e.message || e).replace(/^[A-Z_]+: /, '');
}
// One message to the worker. A refusal shows in the panel as a note; the next state replaces the view as usual.
async function send(msg) {
  ui.error = null;
  try {
    const res = await chrome.runtime.sendMessage(msg);
    const err = errText(res);
    if (err) { ui.error = err; render(); }
    return res || {};
  } catch (e) {
    ui.error = String((e && e.message) || e);
    render();
    return { error: ui.error };
  }
}
const act = (type, extra) => () => send({ type, ...extra });

function openTab(tabId) {
  ui.list = false;
  return send({ type: PANEL.TAB, tab_id: tabId }).then(res => {
    if (res.tab) { ui.override = res.tab; ui.overrideId = tabId; }
    render();
  });
}

// ---------- small pieces ----------
const time = at => (at ? new Date(at).toLocaleTimeString('en-GB', { hour12: false }) : '');
function ago(ms) {
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (s < 60) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const hours = Math.round(m / 60);
  return hours < 24 ? `${hours} h ago` : `${Math.round(hours / 24)} d ago`;
}
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const bare = url => String(url || '').replace(/^[a-z][a-z0-9+.-]*:\/\//i, '');
const AGENTS = { claude: ['C', 'Claude'], codex: ['X', 'Codex'], opencode: ['O', 'OpenCode'] };
function agentTile(agent, name, small) {
  const known = AGENTS[agent];
  const label = known ? known[1] : 'Agent';
  return h('span', { class: `agent ${known ? agent : 'other'}${small ? ' s18' : ''}`, role: 'img', 'aria-label': label, title: label }, known ? known[0] : String(name || '?').slice(0, 1).toUpperCase());
}
const chip = (text, tone) => h('span', { class: `chip${tone ? ' ' + tone : ''}` }, text);
const eng = name => (name ? h('span', { class: 'eng' }, name) : null);
const btn = (text, cls, onclick, opts = {}) => h('button', { type: 'button', class: cls, onclick, disabled: opts.disabled, 'data-fid': opts.fid || text, title: opts.title, 'aria-label': opts.label },
  opts.icon ? icon(opts.icon, 18) : null, text);
const note = (tone, iconName, ...kids) => h('div', { class: `note ${tone}` }, icon(iconName, 20), h('div', null, ...kids));
const statusNote = (tone, iconName, ...kids) => { const n = note(tone, iconName, ...kids); n.setAttribute('role', 'status'); return n; };
const hl = text => h('div', { class: 'hl' }, text);
const card = (cls, ...kids) => h('div', { class: `card ${cls || ''}` }, ...kids);

function iconButton(label, name, onclick, badge) {
  return h('button', { type: 'button', class: 'iconbtn', 'aria-label': label, title: label, onclick, 'data-fid': label }, icon(name, 0), badge ? h('span', { class: 'badge', 'aria-hidden': 'true' }, String(badge)) : null);
}
function header(title, opts = {}) {
  const tabs = state && state.counts ? state.counts.tabs : 0;
  return h('header', null,
    opts.back ? iconButton('Back', 'back', opts.back) : h('span', { class: 'logo', 'aria-hidden': 'true' }, 'T'),
    h('h1', null, title),
    opts.noList ? null : iconButton('All T-Agent tabs', 'list', () => { ui.list = true; ui.override = null; ui.overrideId = null; render(); }, tabs > 0 ? tabs : 0),
    iconButton('Settings', 'gear', () => chrome.runtime.openOptionsPage()),
    iconButton('Close side panel', 'close', () => window.close()));
}
const page = (...kids) => h('div', { class: 'body' }, ui.error ? h('div', { class: 'note red', role: 'alert' }, icon('warn', 20), h('div', null, ui.error)) : null, ...kids);

function tabCard(tab, chipEl) {
  return card('head', h('div', { class: 'row' },
    h('span', { class: 'fav', 'aria-hidden': 'true' }, String((tab.site && tab.site.label) || tab.title || tab.url || '?').trim().slice(0, 1).toUpperCase()),
    h('div', { class: 'grow' }, h('div', { class: 'tabtitle ellipsis', title: tab.title || '' }, tab.title || tab.url || 'Untitled page'),
      h('div', { class: 'sub' }, icon('globe', 14), h('span', { class: 'ellipsis' }, tab.site ? tab.site.label : bare(tab.url)))),
    chipEl));
}
function sessionLine(s) {
  if (!s) return null;
  return h('div', { class: 'sessline' }, agentTile(s.agent, s.name),
    h('div', { class: 'grow' }, h('div', { class: 'tabtitle ellipsis' }, s.task_title || s.name),
      h('div', { class: 'sub ellipsis' }, `${s.name || ''}${s.engine ? ' · ' : ''}`, eng(s.engine))));
}
function shortcutLine() {
  const keys = String((state && state.shortcut) || '').split('+').filter(Boolean);
  if (!keys.length) return null;
  const out = [];
  keys.forEach((k, i) => { if (i) out.push(' '); out.push(h('kbd', null, k)); });
  return h('div', { class: 'shortcut' }, icon('kbd', 16), 'Stop from anywhere in the browser: ', out);
}
const spacer = () => h('div', { class: 'spacer' });

// ---------- steps ----------
const RESULT = { running: ['Running', 'blue'], done: ['Done', 'green'], failed: ['Failed', 'red'], cancelled: ['Cancelled', 'grey'], refused: ['Refused', 'amber'], waiting: ['Waiting', 'amber'] };
function stepsCard(steps, title) {
  const list = (steps || []).slice(0, 10);
  if (!list.length) return null;
  return h('div', null, hl(title), card('tight', list.map(s => {
    const [label, tone] = RESULT[s.state] || ['Done', 'green'];
    return h('div', { class: 'step' }, h('time', null, time(s.at)), h('span', { class: 'text', title: s.text || '' }, s.text || ''),
      s.state === 'running' ? icon('spin', 16, 'spin') : null, chip(label, tone === 'grey' ? '' : tone));
  })));
}
function nowCard(tab) {
  const cur = tab.current, last = (tab.steps || [])[0];
  const running = cur && cur.state === 'running';
  const text = (cur && cur.text) || (last && last.text) || 'Waiting for the next step';
  const label = tab.state === 'waiting' ? 'Waiting for you' : 'Working';
  const n = tab.step_no || (cur && cur.seq) || (last && last.seq);
  const queue = tab.queued > 0 ? `${plural(tab.queued, 'more step is', 'more steps are')} waiting in the queue.` : 'Nothing is waiting in the queue.';
  return card('working now', h('div', { class: 'row' }, running ? icon('spin', 22, 'spin') : null,
    h('div', { class: 'grow' }, h('div', { class: 'state' }, `${label}${n ? ' · step ' + n : ''}`), h('div', { class: 'what' }, text))), h('div', { class: 'queue' }, queue));
}

// ---------- views ----------
function stateChip(tab) {
  if (tab.kind === 'yours') return chip('Yours');
  if (tab.state === 'stopped') return chip('Stopped', 'red');
  if (tab.state === 'paused') return chip('Paused', 'amber');
  if (tab.state === 'waiting') return chip('Waiting for you', 'amber');
  return tab.kind === 'owned' ? chip('Opened by session') : chip('Handed', 'blue');
}

function sessionRows(sessions, selKey, visible) {
  const group = h('div', { class: 'stack', role: 'radiogroup', 'aria-label': 'Sessions' });
  visible.forEach(s => {
    const on = s.key === selKey;
    const row = h('div', {
      class: 'sessrow', role: 'radio', 'aria-checked': on ? 'true' : 'false', tabindex: on ? '0' : '-1', 'data-fid': 'sess:' + s.key, 'data-key': s.key,
      'aria-label': `${s.task_title || s.name}, ${s.name}${s.engine ? ', ' + s.engine : ''}`,
      on: { click: () => choose(s.key), keydown: e => radioKey(e, visible, s.key) },
    }, h('span', { class: 'radio', 'aria-hidden': 'true' }),
      h('div', { class: 'grow' }, sessionLine(s), s.last_browser_at ? h('div', { class: 'used' }, `Used the browser ${ago(s.last_browser_at)}`) : null));
    group.append(row);
  });
  return group;
}
function choose(key) { ui.selected = key; render(); }
function radioKey(e, visible, key) {
  const i = visible.findIndex(s => s.key === key);
  let to = null;
  if (e.key === 'ArrowDown' || e.key === 'ArrowRight') to = visible[(i + 1) % visible.length];
  else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') to = visible[(i - 1 + visible.length) % visible.length];
  else if (e.key === 'Home') to = visible[0];
  else if (e.key === 'End') to = visible[visible.length - 1];
  else if (e.key === ' ' || e.key === 'Enter') to = visible[i];
  if (!to) return;
  e.preventDefault();
  choose(to.key);
}

function yoursView(tab) {
  const conn = state.connection, sessions = state.sessions || { status: 'idle', list: [], total: 0 };
  const out = [tabCard(tab, chip('Yours'))];
  if (!tab.scriptable) return [...out, h('div', { class: 'intro' }, 'T-Agent cannot use this page. Browser pages, the Chrome Web Store and files are never handed over.')];
  if (conn.legacy || sessions.status === 'unsupported') {
    return [...out, note('amber', 'info', `${conn.server_name || 'This T-Agent'} is too old for the side panel and session permissions. Handing over works as before: any session can use the page. Update T-Agent to bind it to one session.`),
      spacer(), btn('Hand over this page', 'primary block', act('handover', { tab_id: tab.tab_id }), { icon: 'handover', fid: 'handover' })];
  }
  if (sessions.status === 'idle' || sessions.status === 'loading') {
    return [...out, spacer(), statusNote('blue', 'info', 'Loading the agent sessions…'), spacer()];
  }
  if (sessions.status === 'error') {
    return [...out, note('red', 'warn', h('b', null, 'Could not load the agent sessions.'), sessions.error ? h('div', { class: 'muted' }, String(sessions.error)) : null),
      btn('Try again', 'outline block', act(PANEL.SESSIONS, { refresh: true }), { fid: 'retry' })];
  }
  const list = sessions.list || [];
  if (!list.length) {
    return [...out, h('div', { class: 'empty' }, h('span', { class: 'disc' }, icon('terminal', 28)), h('div', { class: 'big' }, 'No agent session is running'),
      h('div', { class: 'intro' }, 'Start Claude Code, Codex or OpenCode in a T-Agent task. It shows up here, and you can hand it this page.'),
      btn('Open T-Agent', 'outline', act(PANEL.OPEN_TAGENT), { fid: 'open-tagent' }), btn('Check again', 'text', act(PANEL.SESSIONS, { refresh: true }), { fid: 'check-again' })),
      h('div', { class: 'footnote', role: 'status' }, `Connected to T-Agent${conn.server_name ? ' on ' + conn.server_name : ''}`)];
  }
  // More than 6 sessions: a search field and 4 rows; a search shows the matches.
  const searchable = list.length > 6, q = searchable ? ui.search.trim().toLowerCase() : '';
  const matches = q ? list.filter(s => [s.task_title, s.name, s.agent, s.engine].some(x => String(x || '').toLowerCase().includes(q))) : list;
  const cap = !searchable ? list.length : q ? 6 : 4;
  const visible = matches.slice(0, cap);
  const selKey = visible.some(s => s.key === ui.selected) ? ui.selected : visible[0] && visible[0].key;
  const more = Math.max(searchable ? Math.max(sessions.total || 0, list.length) - (q ? 0 : visible.length) : 0, 0);
  const moreText = q ? (matches.length > visible.length ? `${matches.length - visible.length} more. Keep typing to narrow it down.` : '')
    : searchable && more > 0 ? `${more} more. Type to search.` : '';
  out.push(h('div', { class: 'intro' }, 'This page is yours. Hand it to one session and it can read and operate this page, on this site only. You can stop it or take the page back at any time.'));
  out.push(h('div', null, hl('Hand this page to a session'),
    searchable ? h('label', { class: 'search', style: 'margin:0 0 6px' }, icon('search', 18),
      h('input', { type: 'search', id: 'search', 'data-fid': 'search', placeholder: `Search ${list.length} sessions`, 'aria-label': `Search ${list.length} sessions`, value: ui.search, autocomplete: 'off',
        on: { input: e => { if (e.isComposing) return; ui.search = e.target.value; render(); }, compositionend: e => { ui.search = e.target.value; render(); } } })) : null,
    visible.length ? sessionRows(list, selKey, visible) : h('div', { class: 'more', role: 'status' }, `No session matches “${ui.search.trim()}”.`),
    moreText ? h('div', { class: 'more' }, moreText) : null));
  out.push(spacer());
  out.push(btn('Hand over this page', 'primary block', () => send({ type: PANEL.HANDOVER, tab_id: tab.tab_id, session_key: selKey, mode: (state.prefs && state.prefs.default_mode) || 'ask' }),
    { icon: 'handover', fid: 'handover', disabled: !selKey }));
  return out;
}

function crossingView(tab) {
  const c = tab.crossing, s = tab.session || {}, name = s.name || 'The session';
  const from = c.from.site.label, to = c.to.site.label;
  const agent = c.cause === 'agent';
  return [tabCard(tab, chip('Paused', 'amber')), sessionLine(s),
    statusNote('amber', 'warn',
      h('b', null, agent ? `${name} wants to go to ${to}.` : `The page went to ${to}.`),
      h('div', { style: 'margin:4px 0 0' }, agent ? 'Allow it? ' : `Allow ${name} here? `, 'It was handed ', h('b', null, from), ' only.'),
      !agent && c.after_step ? h('div', { style: 'font-size:12px;color:var(--warn);margin-top:6px' }, `The page redirected itself after ${c.after_step.replace(/^Clicking /, '')}.`)
        : !agent ? h('div', { style: 'font-size:12px;color:var(--warn);margin-top:6px' }, 'The page redirected itself.') : null),
    card('', h('div', { class: 'kv' },
      h('div', null, h('span', { class: 'k' }, 'Was'), icon('globe', 16), h('span', { class: 'v' }, bare(c.from.url))),
      h('div', null, h('span', { class: 'k' }, agent ? 'Wanted' : 'Now'), icon('globe', 16), h('b', { class: 'v' }, bare(c.to.url))))),
    h('div', { class: 'intro' }, `${name} is paused. Every command it sends to this tab is refused with a clear message until you answer. It cannot see this page.`),
    spacer(),
    btn('Take back this page', 'outline block', () => answerCrossing(tab, 'take_back'), { icon: 'takeback', fid: 'take_back' }),
    btn(agent ? `Stay on ${from}` : `Go back to ${from}`, 'outline block', () => answerCrossing(tab, 'go_back'), { fid: 'go_back' }),
    btn('Allow once', 'outline block', () => answerCrossing(tab, 'allow_once'), { fid: 'allow_once' }),
    btn('Allow for this handover', 'primary block', () => answerCrossing(tab, 'allow_handover'), { fid: 'allow_handover' }),
    h('div', { class: 'footnote' }, 'Allow once: this page only, until it navigates again.')];
}
const answerCrossing = (tab, answer) => send({ type: PANEL.CROSSING, tab_id: tab.tab_id, answer });

function stoppedNote(tab) {
  const st = tab.stop || {}, c = st.cancelled || 0, r = st.refused || 0;
  const parts = [];
  if (c > 0) parts.push(c === 1 ? 'The running step was cancelled' : `${c} running steps were cancelled`);
  if (r > 0) parts.push(`${plural(r, 'waiting step was', 'waiting steps were')} refused`);
  const what = parts.length ? parts.join(' and ') + '.' : 'Nothing was running.';
  return statusNote('red', 'stop', h('b', null, 'Stopped.'), ' The session was told.',
    h('div', { style: 'font-size:13px;color:var(--text2);margin-top:4px' }, `${what} New browser commands from this session are refused until you resume.`));
}

function handedView(tab) {
  const owned = tab.kind === 'owned', unbound = tab.kind === 'unbound', s = tab.session;
  const st = tab.state, id = tab.tab_id;
  const idleBox = st !== 'working' && st !== 'waiting' && st !== 'stopped' && !owned && !unbound;
  const out = [tabCard(tab, stateChip(tab)), unbound ? null : idleBox ? handedBox(tab) : sessionLine(s)];
  if (unbound) {
    out.push(note('amber', 'info', h('b', null, 'Not bound to a session.'), h('div', null, 'Any session can use this page, on any site. Take it back to end that, then hand it to one session in this panel.')));
  }
  if (owned) {
    const o = tab.owned || {};
    const where = o.window === 'agent' ? 'In T-Agent’s own window, behind yours.' : o.window === 'own' ? 'In your window.' : 'Opened by the session.';
    out.push(h('div', { class: 'row muted', style: 'font-size:12px' }, icon('tab', 14), h('span', null, `${where} ${o.keep ? 'It stays open until you close it.' : 'Closes by itself when the session’s turn ends.'}`)));
  }
  if (st === 'stopped') {
    out.push(stoppedNote(tab), stepsCard(tab.steps, 'Last steps'), spacer());
    out.push(h('div', { class: 'buttons' }, owned ? btn('Close tab', 'outline', act(PANEL.CLOSE_TAB, { tab_id: id }), { fid: 'close_tab' }) : btn('Take back', 'outline', act(PANEL.TAKEBACK, { tab_id: id }), { fid: 'takeback' }),
      btn('Resume', 'primary', act(PANEL.RESUME, { tab_id: id }), { icon: 'play', fid: 'resume' })));
    if (s) {
      const done = ui.interrupted.has(id);
      out.push(h('div', { class: 'center' }, btn(done ? 'Interrupt sent' : 'Interrupt the session’s turn too', 'text link', () => send({ type: PANEL.INTERRUPT, tab_id: id }).then(res => { if (!res.error) { ui.interrupted.add(id); render(); } }), { fid: 'interrupt', disabled: done })));
    }
    return out;
  }
  if (unbound) {
    out.push(stepsCard(tab.steps, 'Recent steps'), spacer(), btn('Take back this page', 'outline block', act(PANEL.TAKEBACK, { tab_id: id }), { icon: 'takeback', fid: 'takeback' }));
    return out;
  }
  if (st === 'working' || st === 'waiting') {
    out.push(nowCard(tab), stepsCard(tab.steps, 'Steps'), spacer(), btn('Stop', 'danger block big', act(PANEL.STOP, { tab_id: id }), { icon: 'stop', fid: 'stop' }));
  } else {
    // Idle: A2 for a handed page. The mode line of the design belongs to Release 2.
    out.push(statusNote('blue', 'info', h('b', null, 'Idle.'), ' ', h('span', { class: 'muted' }, tab.idle_since ? 'The session has not used this page for 3 minutes.' : 'The session has not used this page yet.')),
      stepsCard(tab.steps, 'Recent steps'), spacer());
    if (owned) out.push(btn('Stop', 'danger block big', act(PANEL.STOP, { tab_id: id }), { icon: 'stop', fid: 'stop' }));
  }
  if (owned) {
    out.push(btn('Close tab', 'outline block', act(PANEL.CLOSE_TAB, { tab_id: id }), { icon: 'close', fid: 'close_tab' }),
      h('div', { class: 'center' }, btn('Show this tab', 'text link', act(PANEL.SHOW_TAB, { tab_id: id }), { fid: 'show_tab' })));
  } else {
    out.push(btn('Take back this page', 'outline block', act(PANEL.TAKEBACK, { tab_id: id }), { icon: 'takeback', fid: 'takeback' }));
  }
  out.push(shortcutLine());
  return out;
}
function handedBox(tab) {
  return card('', h('div', { class: 'muted', style: 'font-size:12px;margin-bottom:6px' }, 'Handed to'), sessionLine(tab.session), h('div', { class: 'divider' }),
    h('div', { class: 'kv' }, h('div', null, icon('globe', 16, 'muted'), h('span', null, 'Allowed on ', siteNames(tab), ' and its subdomains'))));
}
function siteNames(tab) {
  const sites = (tab.handover && tab.handover.sites) || [];
  if (!sites.length) return h('b', null, tab.site ? tab.site.label : 'this site');
  const els = [];
  sites.forEach((x, i) => { if (i) els.push(i === sites.length - 1 ? ' and ' : ', '); els.push(h('b', null, x.label)); });
  return els;
}

function tabView(tab) {
  if (!tab) return [h('div', { class: 'empty' }, h('div', { class: 'big' }, 'No page is open in this window'), h('div', { class: 'intro' }, 'Open a page to hand it to an agent session.'))];
  if (tab.crossing) return crossingView(tab);
  if (tab.kind === 'yours') return yoursView(tab);
  return handedView(tab);
}

// ---------- A5: all tabs ----------
function listRow(t) {
  const s = t.session || {}, st = t.state;
  const tone = st === 'working' ? ['Working', 'blue'] : st === 'waiting' ? ['Waiting for you', 'amber'] : st === 'paused' ? ['Paused', 'amber'] : st === 'stopped' ? ['Stopped', 'red'] : ['Idle', ''];
  const actions = [];
  if (st === 'stopped') {
    actions.push(t.kind === 'owned' ? btn('Close tab', 'text', act(PANEL.CLOSE_TAB, { tab_id: t.tab_id }), { fid: 'close:' + t.tab_id }) : btn('Take back', 'text', act(PANEL.TAKEBACK, { tab_id: t.tab_id }), { fid: 'takeback:' + t.tab_id }),
      btn('Resume', 'outline', act(PANEL.RESUME, { tab_id: t.tab_id }), { fid: 'resume:' + t.tab_id }));
  } else if (st === 'working' && t.kind !== 'owned') actions.push(btn('Stop', 'outline-danger', act(PANEL.STOP, { tab_id: t.tab_id }), { icon: 'stop', fid: 'stop:' + t.tab_id }));
  else if (st === 'waiting' || st === 'paused') actions.push(btn('Review', 'outline', () => openTab(t.tab_id), { fid: 'review:' + t.tab_id }));
  return h('div', { class: 'listrow' },
    h('button', { type: 'button', class: 'open', 'data-fid': 'open:' + t.tab_id, 'aria-label': `Open ${t.title || 'page'}`, onclick: () => openTab(t.tab_id) },
      h('span', { class: 'row', style: 'width:100%' }, h('span', { class: 'fav small', 'aria-hidden': 'true' }, String(t.site_label || t.title || '?').trim().slice(0, 1).toUpperCase()),
        h('span', { class: 'grow ellipsis', style: 'font-weight:500', title: t.title || '' }, t.title || 'Untitled page'), chip(tone[0], tone[1]))),
    h('div', { class: 'meta' }, agentTile(s.agent, s.name, true), h('span', { style: 'white-space:nowrap' }, `${s.name || 'No session'}${s.engine ? ' · ' + s.engine : ''}`), h('span', { class: 'grow' }), h('span', { class: 'ellipsis', style: 'max-width:50%' }, t.site_label || '')),
    actions.length ? h('div', { class: 'actions' }, actions) : null);
}
function listView() {
  const tabs = state.tabs || [], working = state.counts ? state.counts.working : tabs.filter(t => t.state === 'working').length;
  const stopped = tabs.filter(t => t.state === 'stopped');
  const handed = tabs.filter(t => (t.kind === 'handed' || t.kind === 'unbound') && t.state !== 'stopped');
  const owned = tabs.filter(t => t.kind === 'owned' && t.state !== 'stopped');
  const section = (title, rows) => (rows.length ? h('div', null, hl(`${title} (${rows.length})`), card('flush', rows.map(listRow))) : null);
  const out = [section('Handed to a session', handed), section('Opened by sessions', owned), section('Stopped', stopped)];
  if (!tabs.length) out.push(h('div', { class: 'empty' }, h('div', { class: 'big' }, 'No tab is in use'), h('div', { class: 'intro' }, 'Pages you hand to a session and pages a session opens are listed here.')));
  out.push(spacer(), btn(`Stop all (${working} working)`, working ? 'danger block big' : 'block big', act(PANEL.STOP_ALL), { icon: 'stop', fid: 'stop_all', disabled: !working }),
    h('div', { class: 'footnote' }, 'Stop all stops every session in the browser. Nothing is taken back.'));
  return out;
}

// ---------- connection states ----------
function connectionView() {
  const c = state.connection, pairing = c.status === 'needs pairing';
  return [h('div', { class: 'empty' }, h('span', { class: 'disc' }, icon(pairing ? 'lock' : 'terminal', 28)),
    h('div', { class: 'big', role: 'status' }, pairing ? 'This browser is not paired with T-Agent' : 'Not connected to T-Agent'),
    h('div', { class: 'intro' }, pairing ? 'Pair it with a code from T-Agent Settings, Browser extension.' : `Status: ${c.status || 'disconnected'}. It reconnects by itself.`),
    btn('Pair / settings', 'outline', () => chrome.runtime.openOptionsPage(), { fid: 'pair' }))];
}

// ---------- render ----------
function render() {
  const bodyEl = app.querySelector('.body'), scroll = bodyEl ? bodyEl.scrollTop : 0;
  const active = document.activeElement, fid = active && active.getAttribute && active.getAttribute('data-fid');
  const caret = active && active.tagName === 'INPUT' ? [active.selectionStart, active.selectionEnd] : null;
  let head, kids;
  if (!state) { head = header('T-Agent', { noList: true }); kids = [statusNote('blue', 'info', 'Connecting to the T-Agent extension…')]; }
  else if (state.connection.status !== 'connected') { head = header('T-Agent', { noList: true }); kids = connectionView(); }
  else if (ui.list) { head = header('All T-Agent tabs', { back: () => { ui.list = false; render(); }, noList: true }); kids = listView(); }
  else {
    const tab = ui.override || state.tab;
    head = header('T-Agent', ui.override ? { back: () => { ui.override = null; ui.overrideId = null; render(); }, noList: true } : {});
    kids = tabView(tab);
  }
  app.replaceChildren(head, page(...kids.filter(Boolean)));
  const nb = app.querySelector('.body');
  nb.scrollTop = scroll;
  if (fid) {
    const el = [...app.querySelectorAll('[data-fid]')].find(x => x.getAttribute('data-fid') === fid);
    if (el) { el.focus({ preventScroll: true }); if (caret && el.setSelectionRange) try { el.setSelectionRange(caret[0], caret[1]); } catch { /* not a text field */ } }
  }
}

function onState(next) {
  const json = JSON.stringify(next);
  if (json === lastJson) return;
  lastJson = json;
  state = next;
  const id = state.tab ? state.tab.tab_id : null;
  if (id !== ui.tabId) { ui.tabId = id; ui.search = ''; ui.error = null; }
  if (!state.tab || state.tab.state !== 'stopped') ui.interrupted.delete(id);
  const s = state.sessions;
  if (s && s.status === 'idle' && state.connection.status === 'connected' && !state.connection.legacy && !ui.asked) { ui.asked = true; chrome.runtime.sendMessage({ type: PANEL.SESSIONS, refresh: true }).catch(() => {}); }
  if (s && s.status !== 'idle') ui.asked = false;
  render();
  if (ui.overrideId != null) {
    chrome.runtime.sendMessage({ type: PANEL.TAB, tab_id: ui.overrideId }).then(res => {
      if (res && res.tab && ui.overrideId === res.tab.tab_id) ui.override = res.tab; else if (!res || !res.tab) { ui.override = null; ui.overrideId = null; }
      render();
    }).catch(() => {});
  }
}

function connect() {
  port = chrome.runtime.connect({ name: PANEL.PORT });
  port.onMessage.addListener(m => { if (m && m.type === PANEL.STATE && m.state) onState(m.state); });
  port.onDisconnect.addListener(() => { port = null; setTimeout(connect, 1000); });
  port.postMessage({ type: PANEL.HELLO, window_id: windowId });
}

render();
try { windowId = (await chrome.windows.getCurrent()).id; } catch { windowId = null; }
connect();
