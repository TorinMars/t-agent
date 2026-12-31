// The webview of the T-Agent Git view: the branch tree, the log with its graph, and the changed files. It only draws what git/view.js sends
// and sends back what the person did. All text is set with textContent.
(function () {
  'use strict';
  const api = acquireVsCodeApi();
  const send = message => api.postMessage(message);
  const app = document.getElementById('app');
  const ROW = 24;
  const LANE = 14;
  const COLORS = ['var(--vscode-charts-yellow, #c5a332)', 'var(--vscode-charts-purple, #8a63d2)', 'var(--vscode-charts-green, #3fa66a)', 'var(--vscode-charts-blue, #4a86e8)',
    'var(--vscode-charts-orange, #d18616)', 'var(--vscode-charts-red, #e5534b)', '#2aa198', '#b0699f'];
  const dateFormat = new Intl.DateTimeFormat('en-US', { month: 'numeric', day: 'numeric', year: '2-digit', hour: 'numeric', minute: '2-digit' });
  const when = seconds => dateFormat.format(new Date(seconds * 1000));

  const saved = api.getState() || {};
  const ui = { left: saved.left || 280, right: saved.right || 360, open: { local: true, remote: false, tags: false }, search: '', selectedRef: null, selectedHash: null, allBranches: false };
  let data = null; // the last 'state' message
  let rows = [];
  let logInfo = { more: false, graph: true, graphWidth: 1, message: '' };
  let filters = { text: '', regex: false, matchCase: false, branch: '', user: '', date: {}, path: '' };
  let users = null;
  let details = null;
  let compare = null;
  let pendingMore = false;
  let busy = false;

  // ----- DOM -----

  function el(tag, attrs, ...children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(attrs || {})) {
      if (value === undefined || value === null || value === false) continue;
      if (key === 'class') node.className = value;
      else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
      else node.setAttribute(key, value === true ? '' : value);
    }
    for (const child of children.flat()) if (child !== null && child !== undefined && child !== false) node.append(child);
    return node;
  }

  const SVG = 'http://www.w3.org/2000/svg';
  const svgEl = (tag, attrs) => {
    const node = document.createElementNS(SVG, tag);
    for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
    return node;
  };
  const PATHS = {
    search: 'M10.5 4a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13zM15.5 15.5 20 20',
    tag: 'M4 4h7l9 9-7 7-9-9zM8 8h.01',
    star: 'M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.800-5.200-2.800-5.200 2.800 1-5.800L3.500 9.700l5.900-.9z',
    branch: 'M7 3.500a2 2 0 1 0 0 4 2 2 0 0 0 0-4zM7 16.500a2 2 0 1 0 0 4 2 2 0 0 0 0-4zM17 5.500a2 2 0 1 0 0 4 2 2 0 0 0 0-4zM7 7.500v9M17 9.500c0 4-6 3-10 7',
    chevron: 'M9 6l6 6-6 6', down: 'M6 9l6 6 6-6', close: 'M6 6l12 12M18 6 6 18',
    refresh: 'M20 12a8 8 0 1 1-2.300-5.700M20 4v5h-5', fetch: 'M12 4v11M7 11l5 5 5-5M5 20h14', update: 'M18 6 7 17M7 9v8h8', folder: 'M3 6h6l2 2h10v11H3z', file: 'M6 3h8l4 4v14H6zM14 3v4h4',
  };
  function icon(name, cls) {
    const svg = svgEl('svg', { viewBox: '0 0 24 24', class: `icon ${cls || ''}`, 'aria-hidden': 'true' });
    svg.append(svgEl('path', { d: PATHS[name] }));
    return svg;
  }
  const iconButton = (name, label, onclick, cls) => el('button', { class: `iconbtn ${cls || ''}`, title: label, 'aria-label': label, onclick }, icon(name));

  // ----- Skeleton -----

  const banner = el('div', { class: 'banner', hidden: true, role: 'status' });
  const search = el('input', { type: 'text', placeholder: 'Branch or tag', 'aria-label': 'Branch or tag', oninput: () => { ui.search = search.value.trim().toLowerCase(); renderTree(); } });
  const tree = el('div', { class: 'tree', role: 'tree', 'aria-label': 'Branches and tags', onkeydown: treeKey });
  const left = el('section', { class: 'left' }, el('div', { class: 'searchbox' }, icon('search'), search), tree);

  let textTimer = null;
  const textInput = el('input', { type: 'text', placeholder: 'Text or hash', 'aria-label': 'Text or hash', oninput: () => { clearTimeout(textTimer); textTimer = setTimeout(() => setFilter({ text: textInput.value }), 300); } });
  textInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') { clearTimeout(textTimer); setFilter({ text: textInput.value }); } });
  const regexButton = el('button', { class: 'toggle', title: 'Regular expression', 'aria-label': 'Regular expression', 'aria-pressed': 'false', onclick: () => setFilter({ regex: !filters.regex, text: textInput.value }) }, '.*');
  const caseButton = el('button', { class: 'toggle', title: 'Match case', 'aria-label': 'Match case', 'aria-pressed': 'false', onclick: () => setFilter({ matchCase: !filters.matchCase, text: textInput.value }) }, 'Cc');
  const chips = el('div', { class: 'chips' });
  const repoSelect = el('select', { class: 'repo', 'aria-label': 'Repository', title: 'Repository', hidden: true, onchange: () => { ui.selectedHash = null; ui.selectedRef = null; details = null; compare = null; renderRight(); send({ type: 'repository', root: repoSelect.value }); } });
  const refreshButton = iconButton('refresh', 'Refresh', () => send({ type: 'refresh' }));
  const fetchButton = iconButton('fetch', 'Fetch all', () => send({ type: 'fetchAll' }));
  const updateButton = iconButton('update', 'Update', () => send({ type: 'update', ref: ui.selectedRef && ui.selectedRef.startsWith('refs/heads/') ? ui.selectedRef : null }));
  const toolbar = el('div', { class: 'toolbar' },
    el('div', { class: 'searchbox text' }, icon('search'), textInput, regexButton, caseButton), chips, el('div', { class: 'spacer' }), repoSelect, refreshButton, fetchButton, updateButton);
  const list = el('div', { class: 'log', role: 'listbox', tabindex: '0', 'aria-label': 'Commits', onscroll: maybeMore, onkeydown: logKey });
  const mid = el('section', { class: 'mid' }, toolbar, list);

  const filesPane = el('div', { class: 'files' });
  const detailsPane = el('div', { class: 'details' });
  const right = el('section', { class: 'right' }, filesPane, detailsPane);
  const splitter = side => el('div', { class: 'split', role: 'separator', 'aria-orientation': 'vertical', 'aria-label': `Resize the ${side} column`, tabindex: '0', onpointerdown: e => drag(e, side), onkeydown: e => {
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); const step = e.key === 'ArrowRight' ? 16 : -16; ui[side] += side === 'left' ? step : -step; layoutColumns(true); }
  } });
  const cols = el('div', { class: 'cols' }, left, splitter('left'), mid, splitter('right'), right);
  const empty = el('div', { class: 'empty', hidden: true });
  const menu = el('div', { class: 'menu', hidden: true });
  app.append(banner, cols, empty, menu);

  // ----- Columns -----

  function layoutColumns(store) {
    const width = app.clientWidth || 1200;
    let l = Math.max(140, ui.left);
    let r = Math.max(180, ui.right);
    const room = width - 8;
    const middle = Math.min(560, room * 0.52);
    if (l + r > room - middle) { const scale = (room - middle) / (l + r); l = Math.max(130, Math.floor(l * scale)); r = Math.max(160, Math.floor(r * scale)); }
    cols.style.setProperty('--left', `${l}px`);
    cols.style.setProperty('--right', `${r}px`);
    const midWidth = room - l - r;
    cols.classList.toggle('no-author', midWidth < 470);
    cols.classList.toggle('no-date', midWidth < 360);
    cols.classList.toggle('narrow', midWidth < 640);
    if (store) api.setState({ left: ui.left, right: ui.right });
  }
  function drag(event, side) {
    event.preventDefault();
    const start = event.clientX;
    const from = parseInt(cols.style.getPropertyValue(`--${side}`), 10) || ui[side];
    const move = (e) => { ui[side] = from + (side === 'left' ? e.clientX - start : start - e.clientX); layoutColumns(true); };
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }
  window.addEventListener('resize', () => { layoutColumns(); closeMenu(); });

  // ----- Menus and popups -----

  let menuOwner = null;
  function closeMenu() {
    if (menu.hidden) return;
    menu.hidden = true;
    menu.textContent = '';
    if (menuOwner && menuOwner.isConnected) menuOwner.focus();
  }
  function popup(x, y, content, role) {
    menuOwner = document.activeElement;
    menu.textContent = '';
    menu.setAttribute('role', role);
    menu.append(...content);
    menu.hidden = false;
    const box = menu.getBoundingClientRect();
    menu.style.left = `${Math.max(2, Math.min(x, window.innerWidth - box.width - 2))}px`;
    menu.style.top = `${Math.max(2, Math.min(y, window.innerHeight - box.height - 2))}px`;
  }
  const menuItem = (label, run) => el('button', { class: 'item', role: 'menuitem', onclick: () => { closeMenu(); run(); } }, label);
  menu.addEventListener('keydown', (e) => {
    const items = [...menu.querySelectorAll('button, input')];
    const at = items.indexOf(document.activeElement);
    if (e.key === 'Escape') { e.preventDefault(); closeMenu(); }
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); const next = items[(at + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length]; if (next) next.focus(); }
    else if (e.key === 'Tab') closeMenu();
  });
  document.addEventListener('pointerdown', (e) => { if (!menu.hidden && !menu.contains(e.target)) { menu.hidden = true; menu.textContent = ''; } }, true);
  window.addEventListener('blur', closeMenu);

  function branchMenu(ref, x, y) {
    const items = [];
    const act = name => () => send({ type: 'action', name, ref: ref.ref });
    if (ref.ref.startsWith('refs/heads/')) {
      if (!(data.head.branch === ref.name)) items.push(menuItem('Checkout', act('checkout')));
      items.push(menuItem('Update', act('update')));
    } else if (ref.ref.startsWith('refs/remotes/')) {
      items.push(menuItem('Checkout', act('checkout')), menuItem('Pull into Current (Merge)', act('pull')));
    } else items.push(menuItem('Checkout', act('checkout')));
    items.push(menuItem('Compare with Current', act('compare')));
    popup(x, y, items, 'menu');
    const first = menu.querySelector('button');
    if (first) first.focus();
  }

  // ----- Filters -----

  function setFilter(patch) {
    filters = { ...filters, ...patch };
    renderToolbar();
    send({ type: 'filters', filters });
  }
  const shortRef = name => name.replace(/^refs\/(heads|remotes|tags)\//, '');

  function renderToolbar() {
    regexButton.setAttribute('aria-pressed', String(filters.regex));
    caseButton.setAttribute('aria-pressed', String(filters.matchCase));
    if (document.activeElement !== textInput) textInput.value = filters.text;
    const date = filters.date || {};
    const user = filters.user && ((users || []).find(u => u.email === filters.user) || { name: filters.user }).name;
    const values = {
      Branch: filters.branch && shortRef(filters.branch),
      User: user,
      Date: date.preset ? { '24h': 'Last 24 hours', '7d': 'Last 7 days', '30d': 'Last 30 days' }[date.preset] : [date.since && `from ${date.since}`, date.until && `to ${date.until}`].filter(Boolean).join(' '),
      Paths: filters.path,
    };
    const clear = { Branch: { branch: '' }, User: { user: '' }, Date: { date: {} }, Paths: { path: '' } };
    chips.textContent = '';
    for (const [name, value] of Object.entries(values)) {
      chips.append(el('span', { class: 'chip' },
        el('button', { class: 'pick', 'data-filter': name, onclick: e => pickFilter(name, e.currentTarget) }, value ? `${name}: ` : name, value ? el('b', {}, value) : icon('down', 'small')),
        value ? iconButton('close', `Clear the ${name} filter`, () => setFilter(clear[name]), 'mini') : null));
    }
  }

  function pickFilter(name, anchor) {
    const box = anchor.getBoundingClientRect();
    const show = (content) => { popup(box.left, box.bottom + 2, content, 'dialog'); const first = menu.querySelector('input, button'); if (first) first.focus(); };
    if (name === 'Branch' || name === 'User') {
      const query = el('input', { type: 'text', placeholder: `Search ${name.toLowerCase()}`, 'aria-label': `Search ${name.toLowerCase()}` });
      const options = el('div', { class: 'options' });
      const fill = () => {
        const q = query.value.toLowerCase();
        options.textContent = '';
        const all = name === 'Branch'
          ? [{ value: 'HEAD', label: 'HEAD (Current Branch)' }, ...[...data.refs.local, ...data.refs.remote].map(r => ({ value: r.ref, label: r.name }))]
          : (users || []).map(u => ({ value: u.email, label: `${u.name} <${u.email}>` }));
        for (const option of all.filter(o => o.label.toLowerCase().includes(q)).slice(0, 300)) {
          options.append(el('button', { class: 'item', onclick: () => { closeMenu(); setFilter(name === 'Branch' ? { branch: option.value } : { user: option.value }); } }, option.label));
        }
        if (name === 'User' && !users) options.append(el('div', { class: 'hint' }, 'Reading the authors...'));
      };
      query.addEventListener('input', fill);
      if (name === 'User') { popupRefill = fill; send({ type: 'users' }); }
      fill();
      show([query, options]);
      return;
    }
    if (name === 'Date') {
      const date = filters.date || {};
      const since = el('input', { type: 'date', 'aria-label': 'Since', value: date.since || '' });
      const until = el('input', { type: 'date', 'aria-label': 'Until', value: date.until || '' });
      const preset = (value, label) => el('button', { class: 'item', onclick: () => { closeMenu(); setFilter({ date: { preset: value } }); } }, label);
      show([preset('24h', 'Last 24 hours'), preset('7d', 'Last 7 days'), preset('30d', 'Last 30 days'),
        el('label', { class: 'field' }, 'Since', since), el('label', { class: 'field' }, 'Until', until),
        el('button', { class: 'item apply', onclick: () => { closeMenu(); setFilter({ date: { since: since.value, until: until.value } }); } }, 'Apply')]);
      return;
    }
    const file = el('input', { type: 'text', placeholder: 'Path from the repository root', 'aria-label': 'Path', value: filters.path });
    const apply = () => { closeMenu(); setFilter({ path: file.value.trim() }); };
    file.addEventListener('keydown', (e) => { if (e.key === 'Enter') apply(); });
    show([file, el('button', { class: 'item apply', onclick: apply }, 'Apply')]);
  }
  let popupRefill = null;

  // ----- Tree -----

  function refRow(ref, depth, current) {
    const local = ref.ref.startsWith('refs/heads/');
    const name = current ? 'tag' : (local && (ref.name === 'main' || ref.name === 'master')) ? 'star' : ref.ref.startsWith('refs/tags/') ? 'tag' : 'branch';
    const label = ref.ref.startsWith('refs/remotes/') ? ref.branch : ref.name;
    const count = value => (value > 99 ? '99+' : String(value));
    const node = el('div', {
      class: `node ref ${ui.selectedRef === ref.ref ? 'selected' : ''} ${current ? 'current' : ''}`, role: 'treeitem', tabindex: '-1', 'data-ref': ref.ref, title: ref.name,
      onclick: () => { selectNode(node, ref.ref); setFilter({ branch: ref.ref }); },
      ondblclick: () => { if (local && !current) send({ type: 'action', name: 'checkout', ref: ref.ref }); },
      oncontextmenu: (e) => { e.preventDefault(); selectNode(node, ref.ref); branchMenu(ref, e.clientX, e.clientY); },
    }, icon(name, current ? 'current' : name === 'star' ? 'star' : ''), el('span', { class: 'label' }, label),
    local && ref.behind ? el('span', { class: 'incoming', title: `${ref.behind} incoming` }, `\u2199 ${count(ref.behind)}`) : null,
    local && ref.ahead ? el('span', { class: 'outgoing', title: `${ref.ahead} outgoing` }, `\u2197 ${count(ref.ahead)}`) : null);
    node.style.paddingLeft = `${8 + depth * 14}px`;
    return node;
  }
  function selectNode(node, ref) {
    ui.selectedRef = ref;
    for (const other of tree.querySelectorAll('.node.selected')) other.classList.remove('selected');
    node.classList.add('selected');
    node.focus();
  }
  function group(key, label, depth, open, children) {
    const node = el('div', { class: 'node group', role: 'treeitem', tabindex: '-1', 'data-group': key, 'aria-expanded': String(open), onclick: () => { ui.open[key] = !open; renderTree(key); } },
      icon(open ? 'down' : 'chevron', 'small'), el('span', { class: 'label' }, label));
    node.style.paddingLeft = `${8 + depth * 14 - 4}px`;
    return [node, ...(open ? children() : [])];
  }

  function renderTree(focusGroup) {
    const scroll = tree.scrollTop;
    tree.textContent = '';
    if (!data) return;
    const q = ui.search;
    const match = ref => !q || ref.name.toLowerCase().includes(q);
    const searching = Boolean(q);
    const current = data.head.branch;
    const rank = ref => (ref.name === current ? 0 : ref.name === 'main' || ref.name === 'master' ? 1 : 2);
    const byName = (a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name);
    const head = el('div', {
      class: `node head ${ui.selectedRef === 'HEAD' ? 'selected' : ''}`, role: 'treeitem', tabindex: '0', 'data-ref': 'HEAD',
      onclick: () => { selectNode(head, 'HEAD'); setFilter({ branch: 'HEAD' }); },
    }, el('span', { class: 'label' }, data.head.detached ? `HEAD (detached at ${data.head.hash.slice(0, 8)})` : 'HEAD (Current Branch)'));
    head.style.paddingLeft = '26px';
    tree.append(head);
    const capped = (items, depth) => {
      const nodes = items.slice(0, 500).map(ref => refRow(ref, depth, ref.ref.startsWith('refs/heads/') && ref.name === current));
      if (items.length > 500) nodes.push(el('div', { class: 'hint' }, `${items.length - 500} more: search to find them`));
      return nodes;
    };
    tree.append(...group('local', 'Local', 0, searching || ui.open.local, () => capped(data.refs.local.filter(match).sort(byName), 1)));
    tree.append(...group('remote', 'Remote', 0, searching || ui.open.remote, () => {
      const remotes = [...new Set(data.refs.remote.map(r => r.remote))].sort();
      return remotes.flatMap(remote => group(`remote:${remote}`, remote, 1, searching || ui.open[`remote:${remote}`] !== false,
        () => capped(data.refs.remote.filter(r => r.remote === remote && match(r)).sort((a, b) => a.name.localeCompare(b.name)), 2)));
    }));
    tree.append(...group('tags', 'Tags', 0, searching || ui.open.tags, () => capped(data.refs.tags.filter(match).sort((a, b) => b.name.localeCompare(a.name, undefined, { numeric: true })), 1)));
    tree.scrollTop = scroll;
    if (focusGroup) { const node = [...tree.querySelectorAll('[data-group]')].find(n => n.dataset.group === focusGroup); if (node) node.focus(); }
  }

  function treeKey(event) {
    const nodes = [...tree.querySelectorAll('.node')];
    const at = nodes.indexOf(document.activeElement);
    if (at === -1) return;
    const node = nodes[at];
    const ref = node.dataset.ref && data && [...data.refs.local, ...data.refs.remote, ...data.refs.tags].find(r => r.ref === node.dataset.ref);
    const go = (i) => { if (nodes[i]) { nodes[i].focus(); } };
    if (event.key === 'ArrowDown') { event.preventDefault(); go(at + 1); }
    else if (event.key === 'ArrowUp') { event.preventDefault(); go(at - 1); }
    else if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); node.click(); }
    else if ((event.key === 'ArrowRight' && node.getAttribute('aria-expanded') === 'false') || (event.key === 'ArrowLeft' && node.getAttribute('aria-expanded') === 'true')) { event.preventDefault(); node.click(); }
    else if (ref && (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey))) {
      event.preventDefault();
      const box = node.getBoundingClientRect();
      selectNode(node, ref.ref);
      branchMenu(ref, box.left + 24, box.bottom);
    }
  }

  // ----- Log -----

  function refMap() {
    const map = new Map();
    if (!data) return map;
    for (const [kind, refs] of [['local', data.refs.local], ['remote', data.refs.remote], ['tag', data.refs.tags]]) {
      for (const ref of refs) { if (!map.has(ref.hash)) map.set(ref.hash, []); map.get(ref.hash).push({ ...ref, kind }); }
    }
    return map;
  }
  // "origin & master" for a branch and its remote copy at one commit.
  function labelsOf(refs) {
    const locals = refs.filter(r => r.kind === 'local');
    const labels = [];
    const used = new Set();
    for (const local of locals) {
      const twins = refs.filter(r => r.kind === 'remote' && r.branch === local.name);
      twins.forEach(t => used.add(t.ref));
      labels.push({ kind: 'local', text: twins.length ? `${twins.map(t => t.remote).join(' & ')} & ${local.name}` : local.name });
    }
    for (const r of refs) if (r.kind === 'remote' && !used.has(r.ref)) labels.push({ kind: 'remote', text: r.name });
    for (const r of refs) if (r.kind === 'tag') labels.push({ kind: 'tag', text: r.name });
    return labels;
  }

  function graphSvg(graph) {
    const svg = svgEl('svg', { class: 'graph', height: ROW, width: Math.max(1, logInfo.graphWidth) * LANE, 'aria-hidden': 'true' });
    const x = i => i * LANE + LANE / 2;
    const half = (parts, y1, y2) => {
      for (const part of parts) svg.append(svgEl('path', { d: `M${x(part.from)} ${y1}L${x(part.to)} ${y2}`, stroke: COLORS[part.color], class: 'edge' }));
    };
    half(graph.top, 0, ROW / 2);
    half(graph.bottom, ROW / 2, ROW);
    svg.append(svgEl('circle', { cx: x(graph.column), cy: ROW / 2, r: 3.5, fill: COLORS[graph.color] }));
    return svg;
  }

  function logRow(row, refs) {
    const labels = labelsOf(refs.get(row.hash) || []);
    const node = el('div', {
      class: `row ${row.own ? 'own' : ''} ${row.merge ? 'merge' : ''} ${row.head ? 'inhead' : ''} ${ui.selectedHash === row.hash ? 'selected' : ''}`,
      role: 'option', 'aria-selected': String(ui.selectedHash === row.hash), 'data-hash': row.hash, id: `c-${row.hash}`, onclick: () => selectCommit(row.hash),
    },
    el('span', { class: 'author', title: row.author }, row.author),
    el('span', { class: 'date' }, when(row.time)),
    el('span', { class: 'graphcell' }, graphSvg(row.graph)),
    el('span', { class: 'subject', title: row.subject }, row.subject),
    labels.length ? el('span', { class: 'labels', title: labels.map(l => l.text).join('\n') },
      icon('tag', `label-${labels[0].kind}`), el('span', {}, labels[0].text), labels.length > 1 ? el('small', {}, `+${labels.length - 1}`) : null) : null);
    return node;
  }

  function renderLog(append, fresh) {
    const refs = refMap();
    cols.style.setProperty('--graph', `${Math.min(14, Math.max(1, logInfo.graphWidth)) * LANE + 4}px`);
    cols.classList.toggle('flat', !logInfo.graph);
    if (append) {
      for (const row of fresh) list.append(logRow(row, refs));
      return;
    }
    const scroll = list.scrollTop;
    list.textContent = '';
    for (const row of rows) list.append(logRow(row, refs));
    if (!rows.length) list.append(el('div', { class: 'hint center' }, logInfo.message || (data && data.head.empty && !filters.text ? 'No commits yet.' : 'No commits match.')));
    list.scrollTop = scroll;
  }

  function selectCommit(hash) {
    ui.selectedHash = hash;
    for (const node of list.querySelectorAll('.row')) {
      const on = node.dataset.hash === hash;
      node.classList.toggle('selected', on);
      node.setAttribute('aria-selected', String(on));
      if (on) { list.setAttribute('aria-activedescendant', node.id); node.scrollIntoView({ block: 'nearest' }); }
    }
    send({ type: 'select', hash });
  }
  function logKey(event) {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault();
    const at = rows.findIndex(r => r.hash === ui.selectedHash);
    const next = rows[at === -1 ? 0 : at + (event.key === 'ArrowDown' ? 1 : -1)];
    if (next) selectCommit(next.hash);
  }
  function maybeMore() {
    if (logInfo.more && !pendingMore && list.scrollTop + list.clientHeight > list.scrollHeight - ROW * 20) { pendingMore = true; send({ type: 'more' }); }
  }

  // ----- Right column -----

  // Folders with one child are joined: a/b/c.
  function fileTree(files) {
    const root = { dirs: new Map(), files: [] };
    for (const file of files) {
      const parts = file.path.split('/');
      let at = root;
      for (const part of parts.slice(0, -1)) {
        if (!at.dirs.has(part)) at.dirs.set(part, { dirs: new Map(), files: [] });
        at = at.dirs.get(part);
      }
      at.files.push({ ...file, name: parts[parts.length - 1] });
    }
    return root;
  }
  function fileNodes(node, depth, onopen) {
    const out = [];
    for (let [name, dir] of [...node.dirs].sort((a, b) => a[0].localeCompare(b[0]))) {
      while (dir.dirs.size === 1 && !dir.files.length) { const [child, next] = [...dir.dirs][0]; name = `${name}/${child}`; dir = next; }
      const children = el('div', { role: 'group' }, fileNodes(dir, depth + 1, onopen));
      const head = el('button', { class: 'file folder', 'aria-expanded': 'true', onclick: () => { children.hidden = !children.hidden; head.setAttribute('aria-expanded', String(!children.hidden)); } }, icon('folder'), el('span', { class: 'label' }, name));
      head.style.paddingLeft = `${8 + depth * 14}px`;
      out.push(head, children);
    }
    for (const file of node.files.sort((a, b) => a.name.localeCompare(b.name))) {
      const rename = file.status === 'R' || file.status === 'C';
      const item = el('button', { class: `file s${file.status}`, title: rename ? `${file.oldPath} \u2192 ${file.path}` : file.path, onclick: () => onopen(file.path) },
        icon('file'), el('span', { class: 'label' }, file.name), el('span', { class: 'status' }, file.status));
      item.style.paddingLeft = `${8 + depth * 14}px`;
      out.push(item);
    }
    return out;
  }

  function renderRight() {
    filesPane.textContent = '';
    detailsPane.textContent = '';
    detailsPane.hidden = Boolean(compare);
    if (compare) {
      filesPane.append(el('div', { class: 'pane-head' },
        el('span', { class: 'label', title: `${compare.ref} \u2194 ${compare.current} (current)` }, `${compare.ref} \u2194 ${compare.current} (current)`),
        iconButton('close', 'Close the comparison', () => { compare = null; renderRight(); send({ type: 'closeCompare' }); })));
      filesPane.append(...(compare.files.length ? fileNodes(fileTree(compare.files), 0, path => send({ type: 'compareOpen', path })) : [el('div', { class: 'hint center' }, 'No differences.')]));
      return;
    }
    if (!details) { filesPane.append(el('div', { class: 'hint center' }, 'Select a commit to see its changes.')); detailsPane.hidden = true; return; }
    const { commit, files, parentIndex } = details;
    if (commit.parents.length > 1) {
      filesPane.append(el('div', { class: 'parents' }, el('span', {}, `Show changes to parents:`), commit.parents.map((parent, i) => el('button', {
        class: 'link', 'aria-pressed': String(i === parentIndex), onclick: () => send({ type: 'select', hash: commit.hash, parentIndex: i }),
      }, `${i + 1} (${parent.slice(0, 8)})`))));
    }
    filesPane.append(...(files.length ? fileNodes(fileTree(files), 0, path => send({ type: 'openDiff', path })) : [el('div', { class: 'hint center' }, 'No changed files.')]));
    const branches = ui.allBranches ? commit.branches : commit.branches.slice(0, 8);
    detailsPane.append(...[
      el('div', { class: 'title' }, commit.subject),
      commit.body ? el('div', { class: 'body' }, commit.body) : null,
      el('div', { class: 'meta' }, `${commit.short} ${commit.author} <${commit.email}> on ${when(commit.time)}`),
      commit.committer !== commit.author || commit.committerEmail !== commit.email
        ? el('div', { class: 'meta' }, `committed by ${commit.committer} <${commit.committerEmail}> on ${when(commit.committed)}`) : null,
      el('div', { class: 'meta' }, commit.branches.length
        ? `In ${commit.branches.length} branch${commit.branches.length === 1 ? '' : 'es'}: ${branches.join(', ')}` : 'In no branch',
      commit.branches.length > branches.length ? el('button', { class: 'link', onclick: () => { ui.allBranches = true; renderRight(); } }, 'Show all') : null),
    ].filter(Boolean));
  }

  // ----- Banner and messages -----

  function renderBanner(error) {
    banner.textContent = '';
    const operation = data && data.operation;
    banner.hidden = !error && !operation && !busy;
    banner.classList.toggle('error', Boolean(error));
    if (error) banner.append(el('span', {}, error), iconButton('close', 'Dismiss', () => renderBanner()));
    else if (operation) {
      banner.append(el('span', {}, `A ${operation} is in progress.`), el('button', { class: 'link', onclick: () => send({ type: 'openScm' }) }, 'Open Source Control'));
      if (operation === 'merge') banner.append(el('button', { class: 'link', onclick: () => send({ type: 'abortMerge' }) }, 'Abort Merge'));
    } else if (busy) banner.append(el('span', {}, 'Git is working...'));
  }

  function showEmpty(message) {
    empty.textContent = message;
    empty.hidden = false;
    cols.hidden = true;
    banner.hidden = true;
  }

  window.addEventListener('message', ({ data: message }) => {
    if (message.type === 'empty') showEmpty(message.message);
    else if (message.type === 'state') {
      const otherRepo = data && data.repo !== message.repo;
      data = message;
      busy = message.busy;
      if (otherRepo) { rows = []; details = null; compare = null; users = null; ui.selectedHash = null; ui.selectedRef = null; filters = { text: '', regex: false, matchCase: false, branch: '', user: '', date: {}, path: '' }; renderRight(); }
      empty.hidden = true;
      cols.hidden = false;
      repoSelect.hidden = data.repos.length < 2;
      repoSelect.textContent = '';
      repoSelect.append(...data.repos.map(r => el('option', { value: r.root, title: r.root }, r.name)));
      repoSelect.value = data.repo;
      setBusy();
      renderTree();
      renderToolbar();
      renderLog();
      renderBanner();
      layoutColumns();
    } else if (message.type === 'log') {
      pendingMore = false;
      logInfo = { more: message.more, graph: message.graph, graphWidth: message.graphWidth, message: message.message || '' };
      filters = message.filters || filters;
      rows = message.append ? rows.concat(message.rows) : message.rows;
      renderToolbar();
      renderLog(message.append, message.rows);
      maybeMore();
    } else if (message.type === 'users') {
      users = message.users;
      if (!menu.hidden && popupRefill) popupRefill();
      renderToolbar();
    } else if (message.type === 'details') {
      if (message.commit.hash !== ui.selectedHash) return;
      if (!details || details.commit.hash !== message.commit.hash) ui.allBranches = false;
      details = message;
      compare = null;
      renderRight();
    } else if (message.type === 'compare') {
      compare = message.closed ? null : message;
      renderRight();
    } else if (message.type === 'busy') {
      busy = message.busy;
      setBusy();
      renderBanner();
    } else if (message.type === 'error') renderBanner(message.message);
  });
  function setBusy() { for (const button of [refreshButton, fetchButton, updateButton]) button.disabled = busy; }

  renderToolbar();
  renderRight();
  layoutColumns();
  send({ type: 'ready' });
}());
