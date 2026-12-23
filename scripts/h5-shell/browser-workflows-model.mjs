import { keep } from './keep.mjs';
// The pure parts of Settings → Plugin market → Browser workflows (BrowserWorkflows.jsx), tested in test/browser-workflows-model.test.js: which chip and
// words a workflow's last run gets, the time text, the form of the workflow dialog and what a save sends, the sentences of the steps with their inputs
// marked, the rows of "New from a recording" and the suggested name. See "Settings: Browser workflows" in docs/design/browser-workflows.md.
// `t` translates the whole English sentence (public/js/i18n.js); every text is assembled in English first so that one dictionary entry covers it.

const plain = text => text;
const pad = number => String(number).padStart(2, '0');
const DAY = 24 * 60 * 60 * 1000;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const NAME_MAX = 80;
export const REFRESH_MS = 4000; // how often the list is read while a run is open and the group is shown

const startOfDay = at => { const date = new Date(at); return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime(); };

// "Today 09:02", "Yesterday 18:30", else "Nov 25 09:01" (the day is written by Intl in the language of the page); the year is added for another year.
export function whenText(at, now = Date.now(), { t = plain, lang = 'en' } = {}) {
  const ms = Number(at);
  if (!Number.isFinite(ms) || ms <= 0) return '';
  const date = new Date(ms);
  const time = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  const gap = Math.round((startOfDay(now) - startOfDay(ms)) / DAY);
  if (gap === 0) return `${t('Today')} ${time}`;
  if (gap === 1) return `${t('Yesterday')} ${time}`;
  const sameYear = date.getFullYear() === new Date(now).getFullYear();
  let day;
  try { day = new Intl.DateTimeFormat(lang === 'zh' ? 'zh-CN' : 'en-US', { month: 'short', day: 'numeric', ...(sameYear ? {} : { year: 'numeric' }) }).format(date); }
  catch { day = `${MONTHS[date.getMonth()]} ${date.getDate()}`; }
  return `${day} ${time}`;
}

// The day only ("Dec 2"), for the suggested name and "made from a recording on T01, Dec 2".
export function dayText(at, now = Date.now(), { lang = 'en' } = {}) {
  const ms = Number(at);
  if (!Number.isFinite(ms) || ms <= 0) return '';
  const date = new Date(ms);
  const sameYear = date.getFullYear() === new Date(now).getFullYear();
  try { return new Intl.DateTimeFormat(lang === 'zh' ? 'zh-CN' : 'en-US', { month: 'short', day: 'numeric', ...(sameYear ? {} : { year: 'numeric' }) }).format(date); }
  catch { return `${MONTHS[date.getMonth()]} ${date.getDate()}`; }
}

const stepOf = run => {
  if (run && run.failed && Number.isInteger(run.failed.step) && run.failed.step > 0) return run.failed.step;
  return (Number(run && run.steps_done) || 0) + 1;
};

// The chip and the words of one run record (a `last_run` of the list, or a row of the runs of a workflow).
// -> { tone: 'success' | 'warning' | 'info' | 'default', text, running }. `thisEngine`: the instance id of the engine that serves the page: the step counter of a running
// run is known on its own engine only (`run.live.step`), another engine shows "Running on <name>" ("Risks" in docs/design/browser-workflows.md).
export function runChip(run, { t = plain, thisEngine = null } = {}) {
  if (!run || typeof run !== 'object') return { tone: 'default', text: t('Not run yet'), running: false };
  const total = Number(run.steps_total) || 0;
  switch (run.outcome) {
    case 'running': {
      const who = (run.session && run.session.name) || '';
      const here = !run.engine || !thisEngine || run.engine.instance_id === thisEngine;
      const step = run.live && Number.isInteger(run.live.step) && run.live.step > 0 ? run.live.step : 0;
      // The pieces are translated one by one: a whole "Running · step 3 of 7 · claude-1" would also match the dictionary's "Running {1}".
      if (here && step && total) return { tone: 'info', text: [t('Running'), t(`step ${step} of ${total}`), who].filter(Boolean).join(' · '), running: true };
      if (!here && run.engine && run.engine.name) return { tone: 'info', text: t(`Running on ${keep(run.engine.name)}`), running: true };
      return { tone: 'info', text: [t('Running'), who].filter(Boolean).join(' · '), running: true };
    }
    case 'ok': return { tone: 'success', text: t('Done'), running: false };
    case 'denied': return { tone: 'warning', text: t(`Not allowed at step ${stepOf(run)}`), running: false };
    case 'needs_person': return { tone: 'warning', text: t(`Waiting for you at step ${stepOf(run)}`), running: false };
    case 'stopped':
    case 'failed':
      if (run.failed && run.failed.code === 'WORKFLOW_RUN_LOST') return { tone: 'warning', text: t('Did not finish'), running: false };
      return { tone: 'warning', text: t(`Stopped at step ${stepOf(run)}`), running: false };
    default: return { tone: 'default', text: t('Not run yet'), running: false };
  }
}

// The line of a row about the last run: the chip text and, after it, "Today 09:02 · T01" (nothing for a workflow that was never run, nor for a run that is going).
export function lastRunLine(run, options = {}) {
  const chip = runChip(run, options);
  if (!run || chip.running) return { ...chip, when: '', where: '' };
  const now = options.now === undefined ? Date.now() : options.now;
  return { ...chip, when: whenText(run.finished_at || run.started_at, now, options), where: (run.engine && run.engine.name) || '' };
}

// What the engine's list answer holds: the engine, the summaries (newest first) and the limit; an answer of another shape is an empty list.
export function normalizeList(answer) {
  const source = answer && typeof answer === 'object' ? answer : {};
  const workflows = (Array.isArray(source.workflows) ? source.workflows : []).filter(item => item && typeof item.id === 'string');
  return {
    engine: source.engine && typeof source.engine === 'object' ? source.engine : null,
    workflows,
    limit: source.limits && Number.isInteger(source.limits.workflows) ? source.limits.workflows : 50,
  };
}

// True while any workflow's last run is going (the list is then read again every REFRESH_MS).
export const anyRunning = workflows => (workflows || []).some(item => item && item.last_run && item.last_run.outcome === 'running');

// "7 steps": the number, then the noun translated on its own ("steps" has a dictionary entry; a template like "{1} steps" would also match "Next steps").
export const countText = (count, one, many, t = plain) => `${count} ${t(count === 1 ? one : many)}`;

// ---- The workflow dialog ----

// The inputs of a workflow as the form edits them: { name: value }. A "must be given" input (default null) is an empty text.
export function inputValues(workflow) {
  const values = {};
  for (const item of (workflow && Array.isArray(workflow.vars) ? workflow.vars : [])) values[item.name] = typeof item.default === 'string' ? item.default : '';
  return values;
}

// The state a form starts from, and the same shape for the form being edited: { name, values }.
export const formState = workflow => ({ name: workflow && typeof workflow.name === 'string' ? workflow.name : '', values: inputValues(workflow) });

// Whether the form differs from the loaded workflow (Save is on only then). The name is compared trimmed; typing the loaded value back is "no change".
export function changed(workflow, form) {
  if (!workflow || !form) return false;
  const first = formState(workflow);
  if (String(form.name).trim() !== first.name.trim()) return true;
  return Object.keys(first.values).some(name => (form.values && form.values[name] !== undefined ? form.values[name] : first.values[name]) !== first.values[name]);
}

// The name is 1 to 80 characters on one line ('' when it is fine, else the English problem).
export function nameProblem(name) {
  const text = String(name == null ? '' : name).trim();
  if (!text) return 'Enter a name';
  if (text.length > NAME_MAX) return `The name is at most ${NAME_MAX} characters`;
  return '';
}

// The body of PATCH /api/browser-workflows/:id: only what changed (`name`, `defaults` with the inputs whose starting value changed).
export function patchBody(workflow, form) {
  const first = formState(workflow);
  const body = {};
  if (String(form.name).trim() !== first.name.trim()) body.name = String(form.name).trim();
  const defaults = {};
  for (const name of Object.keys(first.values)) {
    const value = form.values && form.values[name] !== undefined ? form.values[name] : first.values[name];
    if (value !== first.values[name]) defaults[name] = value;
  }
  if (Object.keys(defaults).length) body.defaults = defaults;
  return body;
}

// The workflow as the Run dialog should read it: the stored document with the starting values of the form (a run starts from what the person sees).
export function withValues(workflow, form) {
  if (!workflow) return workflow;
  const values = (form && form.values) || {};
  return { ...workflow, vars: (workflow.vars || []).map(item => (values[item.name] !== undefined && (typeof item.default === 'string' || values[item.name] !== '') ? { ...item, default: values[item.name] } : item)) };
}

// A sentence of a step cut at its inputs: "Type {search} into “Search reports”" -> [{ text: 'Type ' }, { text: '{search}', input: true }, ...].
// The sentence is translated as a whole first (its dictionary entries have the inputs inside), then cut.
export function sentenceParts(sentence) {
  const parts = [];
  let last = 0;
  const text = String(sentence == null ? '' : sentence);
  for (const match of text.matchAll(/\{[a-z][a-z0-9_]{0,31}\}/g)) {
    if (match.index > last) parts.push({ text: text.slice(last, match.index) });
    parts.push({ text: match[0], input: true });
    last = match.index + match[0].length;
  }
  if (last < text.length) parts.push({ text: text.slice(last) });
  return parts;
}

// The steps of the dialog: { n, text (English sentence), after } where `after` is the second line ("then the page is acme.example/reports/search*").
export function stepLines(workflow, texts) {
  const steps = workflow && Array.isArray(workflow.steps) ? workflow.steps : [];
  return steps.map((step, index) => ({
    n: index + 1,
    text: (Array.isArray(texts) && typeof texts[index] === 'string' && texts[index]) || String(step.do || ''),
    after: step.expect_url ? `then the page is ${step.expect_url}` : '',
  }));
}

// "made from a recording on T01, Dec 2" under the name ('' for a workflow no recording made).
export function sourceLine(workflow, now = Date.now(), { lang = 'en' } = {}) {
  const source = workflow && workflow.source;
  if (!source || typeof source !== 'object') return '';
  const day = dayText(source.at, now, { lang });
  const where = source.engine ? ` on ${source.engine}` : '';
  return `made from a recording${where}${day ? `, ${day}` : ''}`;
}

// One row of "Last runs": the time, the engine, who ran it, the chip and, for a stopped run, why.
export function runRow(run, options = {}) {
  const now = options.now === undefined ? Date.now() : options.now;
  const chip = runChip(run, options);
  const session = run && run.session;
  const who = session ? [session.name, session.task_title].filter(Boolean).join(' · ') : '';
  const reason = run && run.failed && run.failed.code !== 'WORKFLOW_RUN_LOST' && run.failed.message ? String(run.failed.message) : '';
  return { id: run && run.id, when: whenText(run && (run.finished_at || run.started_at), now, options), where: (run && run.engine && run.engine.name) || '', who, reason, tone: chip.tone, text: chip.text };
}

// ---- New from a recording ----

const hostOf = origin => String(origin == null ? '' : origin).replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').replace(/\/.*$/, '');

// One row of the list of recordings: the site (the first origin, "+2" for more), "Today 08:51 · 38 actions · recorded by claude-1".
export function recordingRow(recording, now = Date.now(), options = {}) {
  const origins = recording && Array.isArray(recording.origins) ? recording.origins.map(hostOf).filter(Boolean) : [];
  const site = origins.length ? `${origins[0]}${origins.length > 1 ? ` +${origins.length - 1}` : ''}` : '';
  const actions = Number(recording && recording.actions) || 0;
  const by = recording && recording.by && (recording.by.name || recording.by.task_title) ? recording.by.name || recording.by.task_title : '';
  const t = (options && options.t) || plain;
  const parts = [whenText(recording && (recording.stopped_at || recording.started_at), now, options), countText(actions, 'action', 'actions', t)];
  if (by) parts.push(t(`recorded by ${keep(by)}`));
  return { id: recording && recording.recording_id, site, detail: parts.join(' · ') };
}

// The name the preview starts with: the engine's suggestion, else "<site>, <day>" (at most 80 characters).
export function suggestedName(preview, recording, now = Date.now(), options = {}) {
  const given = preview && typeof preview.name === 'string' ? preview.name.trim() : '';
  if (given) return given.slice(0, NAME_MAX);
  const site = (preview && preview.workflow && preview.workflow.site) || (recording && Array.isArray(recording.origins) && recording.origins.length ? hostOf(recording.origins[0]) : '') || 'workflow';
  const day = dayText(recording && (recording.started_at || recording.stopped_at), now, options);
  return `${site}${day ? `, ${day}` : ''}`.slice(0, NAME_MAX);
}

// The inputs the preview found: [{ name, label, value }] ("starts as" the recorded value; '' for one that must be given).
export function foundInputs(workflow) {
  return (workflow && Array.isArray(workflow.vars) ? workflow.vars : []).map(item => ({ name: item.name, label: item.label || item.name, value: typeof item.default === 'string' ? item.default : '' }));
}

// The warnings of a preview, in order, as the engine's English messages (one line each); an unknown shape is skipped.
export const warningLines = warnings => (Array.isArray(warnings) ? warnings : []).filter(item => item && typeof item.message === 'string' && item.message).map(item => ({ code: String(item.code || ''), message: item.message, step: Number.isInteger(item.step) ? item.step : null }));
