'use strict';
// Recording to workflow draft (package C): a fixed converter, no model. `lines` is an async (or plain) iterable of the recording's JSON lines
// (the items of extensions/chrome/page.js `installRecorder` and `agentItem` / the `nav` items of background.js); the answer is
// { draft, warnings: [{ code, message, step? }], stats }. `draft` is a workflow without id, clocks and version (`source` is null: the caller
// that knows the recording fills it). `step` of a warning is the 1-based number of the step. The rules: "Making one from a recording" in
// docs/design/browser-workflows.md.

const { LIMITS, WorkflowError } = require('./browser-workflow-schema');
const { slug } = require('./browser-workflow-text');

const ACTIONS = new Set(['click', 'input', 'change', 'submit', 'key', 'nav']);
const NAMED_KEYS = new Set(['Enter', 'Escape', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Backspace', 'Delete', 'Space', 'Home', 'End', 'PageUp', 'PageDown']);
const MODIFIERS = ['Control', 'Meta', 'Shift', 'Alt'];
const NO_TYPING = new Set(['checkbox', 'radio', 'file', 'button', 'submit', 'reset', 'image']);
const REDACTED = /^<redacted:\d+>$/;
const HAS_REDACTED = /<redacted:\d+>/;
const EFFECT_MS = 3000;      // a nav this soon after a step is that step's effect
const DOUBLE_MS = 400;       // two clicks on one element this close are a double click
const TOGGLE_MS = 500;       // a click this close before a change with `checked` is the same act
const ENTER_MS = 5000;       // an Enter this soon after typing submits the field

const flat = value => String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
const text = value => (typeof value === 'string' ? value : '');
const isHttp = url => /^https?:\/\//i.test(text(url));

// The recording's host as the site library names it (no www., no port); the library's own function when it can be loaded.
function siteOf(url) {
  try { return require('../services/browser-sites').normalizeHost(url); } catch { /* fall through */ }
  try { return new URL(url).hostname.replace(/^www\./, '').toLowerCase(); } catch { return ''; }
}

// An address of a step: the fragment and the query parameters that hold a redacted value are dropped (a secret is never kept, not even as a mark).
function cleanUrl(url) {
  let [rest, hash] = text(url).split(/#(.*)/s);
  if (hash !== undefined && (HAS_REDACTED.test(hash) || hash === '')) hash = undefined;
  const [path, query] = rest.split(/\?(.*)/s);
  let kept = '';
  if (query) kept = query.split('&').filter(part => part && !HAS_REDACTED.test(part)).join('&');
  return `${path}${kept ? `?${kept}` : ''}${hash !== undefined ? `#${hash}` : ''}`.slice(0, 2000);
}

// The address pattern a step leads to: origin and path; a path part with 3 or more digits in a row, a long hexadecimal run with a digit in it or
// the value of an input becomes `*`; the query is cut and replaced by `*`.
function pattern(url, values) {
  let parsed;
  try { parsed = new URL(url); } catch { return ''; }
  let path = parsed.pathname;
  try { path = decodeURIComponent(path); } catch { /* keep it */ }
  for (const value of values) if (value.length >= 3) path = path.split(value).join('*');
  path = path.replace(/\d{3,}/g, '*').replace(/(?=[0-9a-f]*\d)[0-9a-f]{8,}/gi, '*').replace(/\*{2,}/g, '*');
  path = path.split('/').map(part => encodeURI(part).replace(/%2A/g, '*')).join('/');
  if (path.length > 1) path = path.replace(/\/+$/, '');
  return `${parsed.origin}${path === '/' && parsed.search ? '/' : path === '/' ? '' : path}${parsed.search ? '*' : ''}`.replace(/\*{2,}/g, '*').slice(0, 500);
}

// The target of a step: the `nearest` element of the item when there is one (the button, not the span inside), else the element itself.
function targetOf(t) {
  if (!t || typeof t !== 'object') return null;
  const near = t.nearest && typeof t.nearest === 'object' ? t.nearest : null;
  const base = near || t;
  const selector = flat(base.selector || t.selector).slice(0, 500);
  if (!selector) return null;
  const names = [];
  const add = value => {
    const name = flat(value).slice(0, 80);
    if (name && !REDACTED.test(name) && !names.includes(name) && names.length < 4) names.push(name);
  };
  const own = !near || near.depth === 0;
  if (near) { add(near.name); add(near.aria_label); if (own) add(t.name); add(near.title); add(near.alt); } else add(t.name);
  // A field's own text is its content (typed text), not a name.
  if (!['input', 'textarea', 'select'].includes(base.tag) && flat(near ? near.text : t.text).length <= 80) add(near ? near.text : t.text);
  const target = { role: flat(base.role || t.role).slice(0, 40), tag: flat(base.tag || t.tag).slice(0, 20), name: names[0] || '', names, selector };
  if (own && t.type) target.input_type = flat(t.type).slice(0, 20);
  return target;
}

const sensitiveTarget = t => !!(t && (t.sensitive || String(t.type || '').toLowerCase() === 'password'));
const toggles = t => {
  const near = (t && t.nearest) || {};
  return ['checkbox', 'radio'].includes(String((t && t.type) || '').toLowerCase()) || ['checkbox', 'switch', 'radio'].includes(near.role || (t && t.role));
};
const secretNote = 'Fill this field yourself; a workflow never stores its value';

async function convertRecording(lines, { source = 'all', mainTab = null, name = '' } = {}) {
  // 1. Read, order, keep what is usable.
  const items = [];
  for await (const line of lines || []) {
    let item = line;
    if (typeof line === 'string') { try { item = JSON.parse(line); } catch { continue; } }
    if (item && typeof item === 'object' && !Array.isArray(item)) items.push(item);
  }
  items.forEach((item, i) => { item.__i = i; });
  items.sort((a, b) => (Number.isFinite(a.seq) && Number.isFinite(b.seq) && a.seq !== b.seq ? a.seq - b.seq : a.__i - b.__i));
  const tabOf = item => { const n = Number(item.tab !== undefined && item.tab !== null ? item.tab : item.tab_id); return Number.isFinite(n) && (item.tab ?? item.tab_id) !== null && (item.tab ?? item.tab_id) !== undefined ? n : null; };
  let main = mainTab !== null && mainTab !== undefined && Number.isFinite(Number(mainTab)) ? Number(mainTab) : null;
  if (main === null) for (const item of items) { const tab = tabOf(item); if (tab !== null) { main = tab; break; } }
  const wanted = item => source === 'all' || (source === 'agent') === (item.source === 'agent');

  const warnings = [];
  const work = [];
  let otherTabs = 0;
  for (const item of items) {
    // A mark (`tcli browser record mark`, "Mark this step" in the side panel) cuts a step, whoever made it and in whichever tab.
    if (item.kind === 'mark' && flat(item.text)) { work.push(item); continue; }
    if (!ACTIONS.has(item.kind) || !wanted(item)) continue;
    const tab = tabOf(item);
    if (main !== null && tab !== null && tab !== main) { if (item.kind !== 'submit') otherTabs++; continue; }
    work.push(item);
  }
  if (otherTabs) warnings.push({ code: 'OTHER_TABS', message: `${otherTabs} recorded items in other tabs were left out; a workflow follows the first tab only` });

  // 2. Where it starts: the address of the first usable item of the first tab.
  let start = '';
  for (const item of items) {
    if (!ACTIONS.has(item.kind) || (main !== null && tabOf(item) !== null && tabOf(item) !== main)) continue;
    const candidates = item.kind === 'nav' ? (item.source === 'agent' && item.action === 'open' ? [item.to] : [item.from, item.to]) : [item.url];
    start = candidates.find(isHttp) || '';
    if (start) break;
  }
  if (!start) throw new WorkflowError('WORKFLOW_RECORDING_EMPTY');
  start = cleanUrl(start);

  // 3. The steps. `entries` hold the step and what only the converter needs (time, source, flags).
  const entries = [];
  // A mark starts a new step: what came before it is never merged with what follows (`barrier` is how many entries were there), and the mark's
  // text is the next step's `note`, its title (`pendingNote`).
  let barrier = 0,
    pendingNote = null;
  const last = () => (entries.length > barrier ? entries[entries.length - 1] : undefined);
  const push = (step, item, extra = {}) => {
    if (pendingNote && step.do !== 'manual') { step.note = pendingNote; pendingNote = null; }
    entries.push({ step, at: Number.isFinite(item.at) ? item.at : null, source: item.source === 'agent' ? 'agent' : 'user', ...extra });
  };
  const within = (item, entry, ms) => !entry || entry.at === null || !Number.isFinite(item.at) || item.at - entry.at <= ms;
  const addGo = (url, item) => {
    const clean = cleanUrl(url);
    const prior = entries[entries.length - 1];
    if (prior && prior.step.do === 'go' && prior.step.url === clean) { if (item) { prior.at = Number.isFinite(item.at) ? item.at : prior.at; prior.initial = false; } return; }
    push({ do: 'go', url: clean }, item || {}, { at: item && Number.isFinite(item.at) ? item.at : -Infinity });
  };
  addGo(start, null);
  entries[0].initial = true;

  for (let i = 0; i < work.length; i++) {
    const item = work[i];
    if (item.kind === 'mark') {
      barrier = entries.length;
      pendingNote = flat(item.text).slice(0, 200);
      continue;
    }
    const tgt = targetOf(item.target);
    const raw = item.target || {};
    const prior = last();
    const noTarget = () => warnings.push({ code: 'NO_TARGET', message: `A recorded ${item.kind} had no element to find again and was left out` });

    if (item.kind === 'nav') {
      const to = text(item.to || item.url);
      if (!isHttp(to) || item.action === 'reload') continue;
      if (item.source === 'agent') { addGo(to, item); continue; }
      if (prior && within(item, prior, EFFECT_MS) && prior.at !== -Infinity) {
        if (prior.step.do !== 'go' && flat(item.from) !== flat(to)) prior.effect = to;
        if (Number.isFinite(item.at)) prior.at = item.at;
      } else addGo(to, item);
      continue;
    }

    if (item.kind === 'click') {
      if (!tgt) { noTarget(); continue; }
      const button = ['right', 'middle'].includes(item.button) ? item.button : 'left';
      const count = Number(item.count) === 2 ? 2 : 1;
      if (prior && prior.step.do === 'click' && prior.step.target.selector === tgt.selector && !prior.step.count && (prior.step.button || 'left') === button
        && count === 1 && prior.source === (item.source === 'agent' ? 'agent' : 'user') && Number.isFinite(item.at) && prior.at !== null && item.at - prior.at <= DOUBLE_MS) {
        prior.step.count = 2; prior.at = item.at; continue;
      }
      const step = { do: 'click', target: tgt };
      if (button !== 'left') step.button = button;
      if (count === 2) step.count = 2;
      push(step, item, { selectors: [tgt.selector, flat(raw.selector)], toggle: toggles(raw) });
      continue;
    }

    if (item.kind === 'input' || (item.kind === 'change' && Array.isArray(item.values))) {
      if (!tgt) { noTarget(); continue; }
      const type = String(raw.type || '').toLowerCase();
      if (NO_TYPING.has(type)) continue;
      const isSelect = raw.tag === 'select' || Array.isArray(item.values);
      // Text typed into a contentEditable element (a custom editor, often in an iframe): `text` is what was typed, a piece at a time, so the
      // pieces are added up and the field is never cleared first.
      const editable = item.editable === true && typeof item.text === 'string';
      const values = Array.isArray(item.values) ? item.values.map(String) : [editable ? item.text : text(item.value)];
      const secret = sensitiveTarget(raw) || values.some(value => REDACTED.test(value));
      // The click that opened the field is not a step of its own.
      if (prior && prior.step.do === 'click' && prior.selectors && prior.selectors.includes(tgt.selector) && !prior.step.button && !prior.step.count) {
        const gone = entries.pop();
        if (gone.step.note) pendingNote = gone.step.note;
      }
      const now = last();
      if (secret) {
        if (now && now.step.do === 'manual' && now.step.target && now.step.target.selector === tgt.selector) { now.at = Number.isFinite(item.at) ? item.at : now.at; continue; }
        push({ do: 'manual', target: tgt, note: secretNote }, item, { secret: true });
        continue;
      }
      if (isSelect) {
        if (now && now.step.do === 'select' && now.step.target.selector === tgt.selector && now.source === (item.source === 'agent' ? 'agent' : 'user')) { now.step.values = values; now.at = Number.isFinite(item.at) ? item.at : now.at; continue; }
        push({ do: 'select', target: tgt, values }, item);
        continue;
      }
      const agent = item.source === 'agent';
      if (!agent && now && now.step.do === 'type' && !now.agent && !now.step.submit && now.step.target.selector === tgt.selector) {
        now.step.text = editable && now.editable ? now.step.text + values[0] : values[0]; now.at = Number.isFinite(item.at) ? item.at : now.at; continue;
      }
      push({ do: 'type', target: tgt, text: values[0], clear: editable ? false : agent ? item.clear === true : true }, item, { agent, editable });
      if (agent && item.submit) last().step.submit = true;
      continue;
    }

    if (item.kind === 'change') {
      if (!tgt) continue;
      if (raw.tag === 'select') {
        const now = last();
        if (now && now.step.do === 'select' && now.step.target.selector === tgt.selector) continue;
        const only = Object.values(item.fields || {}).filter(value => typeof value === 'string');
        if (only.length === 1 && !REDACTED.test(only[0]) && !sensitiveTarget(raw)) push({ do: 'select', target: tgt, values: [only[0]] }, item);
        continue;
      }
      if (typeof raw.checked !== 'boolean' || !toggles(raw)) continue;
      // The click on the box and its change are one act: the change says the new state.
      while (last() && last().step.do === 'click' && last().selectors && last().selectors.includes(tgt.selector) && within(item, last(), TOGGLE_MS)) {
        const gone = entries.pop();
        if (gone.step.note) pendingNote = gone.step.note;
      }
      push({ do: 'check', target: tgt, checked: raw.checked }, item);
      continue;
    }

    if (item.kind === 'submit') {
      if (prior && prior.step.do !== 'go' && !prior.step.submit && within(item, prior, EFFECT_MS)) prior.step.submits = true;
      continue;
    }

    if (item.kind === 'key') {
      const key = text(item.key);
      const modifiers = MODIFIERS.filter(m => Array.isArray(item.modifiers) && item.modifiers.includes(m));
      if (!key || REDACTED.test(key) || key === 'Tab') continue;
      if (key === ' ') { if (!modifiers.length) continue; }
      const named = key === ' ' ? 'Space' : key;
      const printable = named.length === 1;
      if (printable ? !(modifiers.includes('Control') || modifiers.includes('Meta')) : !NAMED_KEYS.has(named)) continue;
      if (named === 'Enter' && prior && prior.step.do === 'type' && !prior.step.submit && prior.at !== null && within(item, prior, ENTER_MS)) {
        prior.step.submit = true; if (Number.isFinite(item.at)) prior.at = item.at; continue;
      }
      // Enter or Space on a focused button also clicks it: the click is the step.
      const next = work[i + 1];
      if ((named === 'Enter' || named === 'Space') && !modifiers.length && next && next.kind === 'click' && Number.isFinite(item.at) && Number.isFinite(next.at) && next.at - item.at <= 300) continue;
      const step = { do: 'press', key: named };
      if (modifiers.length) step.modifiers = modifiers;
      push(step, item);
    }
  }

  // 4. Finish: inputs, addresses, ids, warnings.
  const vars = [];
  const byValue = new Map();
  const taken = new Set();
  const variable = (value, target, kind) => {
    if (!value || value.length > LIMITS.default || /\{\{/.test(value)) return null;
    const key = `${kind}\n${value}`;
    if (byValue.has(key)) return byValue.get(key);
    const label = flat(target && (target.name || target.names[0])).slice(0, 60) || (kind === 'choice' ? 'Choice' : 'Input');
    const base = slug(target && (target.name || target.names[0]), 28);
    let candidate = base;
    for (let n = 2; taken.has(candidate); n++) candidate = `${base}_${n}`;
    taken.add(candidate);
    vars.push({ name: candidate, label, default: value, kind });
    byValue.set(key, candidate);
    return candidate;
  };
  for (const entry of entries) {
    const step = entry.step;
    if (step.do === 'type') { const v = variable(step.text, step.target, 'text'); if (v) step.text = `{{${v}}}`; else step.text = step.text.slice(0, 2000); }
    if (step.do === 'select') step.values = step.values.map(value => { const v = variable(value, step.target, 'choice'); return v ? `{{${v}}}` : value; });
  }
  const typed = [...new Set([...byValue.keys()].map(key => key.split('\n').slice(1).join('\n')))];
  for (const entry of entries) if (entry.effect) { const expect = pattern(entry.effect, typed); if (expect) entry.step.expect_url = expect; }

  // Nothing but the address it starts at: no click, typing or navigation to make steps from.
  if (entries.every(entry => entry.initial)) throw new WorkflowError('WORKFLOW_RECORDING_EMPTY');
  if (entries.length > LIMITS.steps) throw new WorkflowError('WORKFLOW_TOO_LARGE', `The recording gives ${entries.length} steps; a workflow has at most ${LIMITS.steps}. Record a shorter task, or split it into two workflows`);
  if (vars.length > LIMITS.vars) throw new WorkflowError('WORKFLOW_TOO_LARGE', `The recording gives ${vars.length} inputs; a workflow has at most ${LIMITS.vars}. Record a shorter task, or split it into two workflows`);

  entries.forEach((entry, index) => {
    entry.step = { id: `s${index + 1}`, ...entry.step };
    const n = index + 1;
    const t = entry.step.target;
    if (entry.secret) warnings.push({ code: 'SECRET_FIELD', step: n, message: `Step ${n} is a field the person fills (its value looks secret and is not kept)` });
    if (entry.toggle) warnings.push({ code: 'TOGGLE_CLICK', step: n, message: `Step ${n} clicks a checkbox or switch, so it toggles it; the recording does not say which state was meant` });
    if (t && !entry.secret && !t.name && !t.names.length && /:nth-of-type\(/.test(t.selector)) {
      warnings.push({ code: 'POSITION_ONLY', step: n, message: `Step ${n} will stop the run if the page moves; give the ${t.role || t.tag || 'element'} a name or a stable selector` });
    }
  });
  // Clicks, and a request that saves something to the page's own site or text that changed on the page, but no typing, key or paste at all:
  // the person typed (or pasted) somewhere the recording could not see, and a replay would click without typing.
  const origin = (() => { try { return new URL(start).origin; } catch { return ''; } })();
  const saves = items.some(item => item.kind === 'request' && /^(POST|PUT|PATCH)$/i.test(text(item.method)) && origin && (() => { try { return new URL(item.url).origin === origin; } catch { return false; } })());
  const textChanged = items.some(item => item.kind === 'dom' && item.summary && Number(item.summary.text) > 0);
  if (work.some(item => item.kind === 'click') && (saves || textChanged) && !items.some(item => ['input', 'key', 'paste'].includes(item.kind) && wanted(item))) {
    warnings.push({ code: 'NO_TEXT_INPUT', message: `This recording has clicks and ${saves ? 'a request that saves something' : 'text that changed on the page'}, but no typing, key or paste: the replay will click but will not type text` });
  }
  const steps = entries.map(entry => entry.step);
  const draft = {
    name: flat(name).slice(0, LIMITS.name), description: '', site: siteOf(start), start_url: start, vars, steps, source: null,
  };
  const stats = { items: items.length, used: work.length, steps: steps.length, vars: vars.length, other_tabs: otherTabs, source };
  return { draft, warnings, stats };
}

module.exports = { convertRecording, pattern, targetOf };
