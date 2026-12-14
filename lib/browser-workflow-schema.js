'use strict';
// The browser workflow document: its limits, names and error codes, the template helpers, the schema and the validation.
// See "The workflow document" in docs/design/browser-workflows.md.

const DAY = 24 * 60 * 60 * 1000;

const LIMITS = Object.freeze({
  workflows: 50,
  bytes: 32 * 1024,
  steps: 60,
  vars: 20,
  name: 80,
  description: 500,
  default: 500,
  runs: 10,                       // run records kept per workflow
  runMaxAgeMs: 30 * DAY,
  tombstoneMaxAgeMs: 180 * DAY,
  lostRunMs: 15 * 60 * 1000,      // a running record with no report for this long reads as stopped
});

const WORKFLOW_ID = /^wf_[a-z0-9]{10}$/;
const RUN_ID = /^wr_[a-z0-9]{10}$/;
const VAR_NAME = /^[a-z][a-z0-9_]{0,31}$/;

const STEP_KINDS = Object.freeze(['go', 'click', 'type', 'select', 'check', 'press', 'wait', 'manual']);
// The steps that put a value into a field (a target that may be sensitive).
const FIELD_STEPS = Object.freeze(['type', 'select', 'check']);

// code -> { status, message } (the default message; the hints are in lib/browser-error-hints.js, the meanings in scripts/tcli-browser-help.js).
const ERRORS = Object.freeze({
  WORKFLOW_NOT_FOUND: { status: 404, message: 'No such workflow' },
  BAD_WORKFLOW_ID: { status: 400, message: 'Workflow ids look like wf_...' },
  INVALID_WORKFLOW: { status: 400, message: 'The workflow is not valid (the format: tcli browser workflow schema)' },
  WORKFLOW_TOO_LARGE: { status: 413, message: 'The workflow is larger than 32 KiB' },
  WORKFLOW_HAS_SECRET: { status: 400, message: 'A value looks like a secret; a workflow never stores one' },
  WORKFLOW_LIMIT: { status: 409, message: 'There are 50 workflows already' },
  WORKFLOW_RECORDING_EMPTY: { status: 422, message: 'The recording has no click, typing or navigation to make steps from' },
  WORKFLOW_VAR_MISSING: { status: 400, message: 'Some inputs have no value' },
  WORKFLOW_TARGET_NOT_FOUND: { status: 404, message: 'The element of a step is not on the page' },
  WORKFLOW_TARGET_AMBIGUOUS: { status: 409, message: 'Several elements match a step' },
  WORKFLOW_TARGET_UNSURE: { status: 409, message: 'The element of a step was found only by its place in the page' },
  WORKFLOW_PAGE_CHANGED: { status: 409, message: 'The page is not where a step should lead' },
  WORKFLOW_WAIT_TIMEOUT: { status: 408, message: 'A wait step did not come true' },
  WORKFLOW_NEEDS_PERSON: { status: 409, message: 'A step only the person may do' },
  WORKFLOW_RUN_NOT_FOUND: { status: 404, message: 'No such run of this terminal' },
  WORKFLOW_NOT_SYNCED: { status: 409, message: 'This device does not have this version of the workflow yet; it arrives with the next settings sync' },
  BROWSER_WORKFLOWS_UNSUPPORTED: { status: 501, message: 'This device runs an older version without browser workflows; update it first' },
});

class WorkflowError extends Error {
  // extra: { problems: [{ field, problem }], field: string }; both optional.
  constructor(code, message, extra = {}) {
    super(message || (ERRORS[code] && ERRORS[code].message) || code);
    this.name = 'WorkflowError';
    this.code = code;
    this.status = (ERRORS[code] && ERRORS[code].status) || 400;
    if (extra && extra.problems) this.problems = extra.problems;
    if (extra && extra.field) this.field = extra.field;
  }
}

// The names used by `{{name}}` in a text, in order of first use, without repeats.
function templateNames(text) {
  const names = [];
  for (const match of String(text == null ? '' : text).matchAll(/\{\{([^{}]*)\}\}/g)) {
    const name = match[1].trim();
    if (!names.includes(name)) names.push(name);
  }
  return names;
}

// Fill `{{name}}` from `values` (an object). A name that has no value is left as it is.
function fill(text, values = {}) {
  return String(text == null ? '' : text).replace(/\{\{([^{}]*)\}\}/g, (whole, raw) => {
    const name = raw.trim();
    return values && Object.prototype.hasOwnProperty.call(values, name) && values[name] != null ? String(values[name]) : whole;
  });
}

// ---- The format and its validation (package S) ----
// SCHEMA is the one description of a workflow: validateWorkflow() walks it, and `tcli browser workflow schema` prints it, so the format a session reads
// is the format the server checks (the same idea as ENTRY_SCHEMA of services/browser-sites.js). Node kinds: text (max_chars, required, keep_empty,
// default, nullable, pattern), int (min, max), flag, time, enum (options), list (max_items, items, large), object (fields; unknown keys are dropped;
// nullable) and variant (an object whose `on` field picks one of `cases`). A list that is left out is stored as an empty list (not one with omit_empty: it is then not stored); a text that is left
// out or empty is not stored unless it has a default or keep_empty.
const NAMED_KEYS = Object.freeze(['Enter', 'Escape', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Backspace', 'Delete', 'Space', 'Home', 'End', 'PageUp', 'PageDown']);
const MODIFIERS = Object.freeze(['Control', 'Meta', 'Shift', 'Alt']);
const MAX_PROBLEMS = 50;

const isObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const chars = value => [...value].length;

const text = (description, extra = {}) => ({ type: 'text', description, ...extra });
const flag = description => ({ type: 'flag', description });
const int = (description, extra = {}) => ({ type: 'int', description, ...extra });
const list = (description, items, extra = {}) => ({ type: 'list', description, items, ...extra });
const object = (description, fields, extra = {}) => ({ type: 'object', description, fields, ...extra });

const TARGET_FIELDS = {
  role: text('The ARIA role of the element ("" when it has none)', { max_chars: 40, keep_empty: true, default: '' }),
  tag: text('The tag name: button, input, select, ...', { max_chars: 20, required: true }),
  name: text('The name to show: the accessible name of the element ("" when it has none)', { max_chars: 80, keep_empty: true, default: '' }),
  names: list('Up to 4 names the element was known by (accessible name, aria-label, name attribute, short text)', text('A name', { max_chars: 80, required: true }), { max_items: 4 }),
  selector: text('The CSS selector as recorded', { max_chars: 500, required: true }),
  input_type: text('The type attribute of an input', { max_chars: 20 }),
};
const target = (description, required) => object(description, TARGET_FIELDS, required ? { required: true } : {});

// A step: the fields every kind has, then the fields of its `do`.
const COMMON_STEP = {
  id: text('s1, s2, ...: unique in the workflow, kept when the workflow is edited', { max_chars: 12, pattern: /^s\d{1,6}$/ }),
  expect_url: text('Where the page is after the step; * stands for any text', { max_chars: 500 }),
  timeout_ms: int('How long to wait for the element or the page, in ms (8000 when left out)', { min: 1000, max: 60000 }),
  note: text('A sentence for people', { max_chars: 200 }),
  submits: flag('True when the step submits a form'),
};
const step = (description, fields) => object(description, { ...COMMON_STEP, ...fields });
const TEMPLATE_NOTE = 'a template: {{name}} is replaced by the input of that name';
const STEP_CASES = {
  go: step('Open an address', { url: text(`The address (${TEMPLATE_NOTE}); http or https`, { max_chars: 2000, required: true }) }),
  click: step('Click an element', {
    target: target('The element', true),
    button: { type: 'enum', description: 'The mouse button (left when left out)', options: ['left', 'right', 'middle'] },
    count: int('1 or 2 (a double click)', { min: 1, max: 2 }),
  }),
  type: step('Type into a field', {
    target: target('The field', true),
    text: text(`The text (${TEMPLATE_NOTE})`, { max_chars: 2000, required: true, keep_empty: true }),
    clear: { type: 'flag', description: 'Clear the field first (true when left out)', default: true },
    submit: flag('Press Enter after typing'),
  }),
  select: step('Choose option(s) of a list', {
    target: target('The select element', true),
    values: list(`The options (${TEMPLATE_NOTE}), 1 to 10`, text('An option', { max_chars: 500, required: true, keep_empty: true }), { max_items: 10, min_items: 1, required: true }),
  }),
  check: step('Check or uncheck a checkbox, radio or switch', {
    target: target('The element', true),
    checked: { type: 'flag', description: 'The state it should have', required: true },
  }),
  press: step('Press a key', {
    key: text(`A named key (${NAMED_KEYS.join(', ')}) or one character together with Control or Meta`, { max_chars: 20, required: true }),
    modifiers: list(`Held keys: ${MODIFIERS.join(', ')}`, { type: 'enum', description: 'A modifier', options: MODIFIERS }, { max_items: 4 }),
  }),
  wait: step('Wait until a text, an element or an address is there', {
    for: object('Exactly one of text, selector, url', {
      text: text(`A text on the page (${TEMPLATE_NOTE})`, { max_chars: 200 }),
      selector: text('A CSS selector', { max_chars: 500 }),
      url: text('An address pattern; * stands for any text', { max_chars: 500 }),
    }, { required: true }),
  }),
  manual: step('A step only the person does (a secret field, a code)', {
    target: target('The field or button the person uses', false),
    note: text('What the person must do', { max_chars: 200, required: true }),
  }),
};

const SCHEMA = Object.freeze({
  type: 'object',
  description: 'One browser workflow: steps a session runs again. Unknown fields are dropped; id, created_at, updated_at, updated_by and version are set by the server on save.',
  fields: {
    id: text('wf_ and 10 letters or digits; a missing or unknown id makes a new workflow', { max_chars: 13, pattern: WORKFLOW_ID }),
    name: text('A short name', { max_chars: LIMITS.name, required: true }),
    description: text('What it does', { max_chars: LIMITS.description, keep_empty: true, default: '' }),
    site: text('The host of start_url, without www. (filled in when left out)', { max_chars: 253 }),
    start_url: text('The address a run starts at; http or https', { max_chars: 2000, required: true }),
    vars: list('The inputs: values the person or the session gives at each run', object('An input', {
      name: text('Lower case letters, digits and _, starting with a letter', { max_chars: 32, required: true, pattern: VAR_NAME }),
      label: text('The name shown to the person', { max_chars: 60, required: true }),
      default: text('The value used when none is given; null means it must be given', { max_chars: LIMITS.default, keep_empty: true, nullable: true }),
      kind: { type: 'enum', description: 'text or choice (an option of a list)', options: ['text', 'choice'], default: 'text' },
    }), { max_items: LIMITS.vars, large: true }),
    steps: list('The steps, in order, 1 to 60', { type: 'variant', description: 'A step; its `do` picks the fields', on: 'do', cases: STEP_CASES }, { max_items: LIMITS.steps, min_items: 1, large: true, required: true }),
    warnings: list('What a replay will not do, noted when the workflow was made from a recording (shown by workflow show)', text('A warning', { max_chars: 300, required: true }), { max_items: 5, omit_empty: true }),
    source: object('Where it was made from', {
      recording_id: text('A recording of tcli browser record', { max_chars: 100 }),
      engine: text('The engine that held the recording', { max_chars: 60 }),
      at: { type: 'time', description: 'When, in ms since 1970' },
    }, { nullable: true }),
    created_at: { type: 'time', description: 'Set by the server' },
    updated_at: { type: 'time', description: 'Set by the server' },
    updated_by: text('The device name; set by the server', { max_chars: 60 }),
    version: int('Raised by 1 on every save; set by the server', { min: 1, max: 1000000000 }),
  },
});

const EXAMPLE = Object.freeze({
  id: 'wf_k3f9x2m1q8',
  name: 'Export the weekly report',
  description: '',
  site: 'acme.example',
  start_url: 'https://acme.example/reports',
  vars: [
    { name: 'search', label: 'Search', default: 'Q3 revenue', kind: 'text' },
    { name: 'period', label: 'Period', default: 'Last week', kind: 'choice' },
  ],
  steps: [
    { id: 's1', do: 'go', url: 'https://acme.example/reports' },
    { id: 's2', do: 'type', target: { role: 'textbox', tag: 'input', name: 'Search reports', names: ['Search reports', 'q'], selector: '#q' }, text: '{{search}}', clear: true },
    { id: 's3', do: 'press', key: 'Enter', expect_url: 'https://acme.example/reports/search*' },
    { id: 's4', do: 'select', target: { role: 'combobox', tag: 'select', name: 'Period', names: ['Period'], selector: 'select[name="period"]' }, values: ['{{period}}'] },
    { id: 's5', do: 'click', target: { role: 'button', tag: 'button', name: 'Apply filters', names: ['Apply filters'], selector: 'form:nth-of-type(1) > button:nth-of-type(2)' } },
    { id: 's6', do: 'click', target: { role: 'button', tag: 'button', name: 'Export report', names: ['Export report'], selector: '#export' } },
    { id: 's7', do: 'wait', for: { text: 'Export ready' }, timeout_ms: 15000 },
  ],
  source: { recording_id: 'rec_mb2k_9f3a', engine: 'T01', at: 1764600000000 },
  created_at: 1764600100000, updated_at: 1764600100000, updated_by: 'T01', version: 1,
});

// Checks one value against its node and returns the clean value (undefined: not stored). Every problem goes to `problems` as { field, problem, code? };
// code is WORKFLOW_TOO_LARGE for a size limit, so one answer can tell the two apart.
function checkValue(spec, value, field, problems) {
  const where = field || '(workflow)';
  const add = (problem, code) => { problems.push(code ? { field: where, problem, code } : { field: where, problem }); };
  const missing = value === undefined || value === null;
  switch (spec.type) {
    case 'text': {
      if (value === null && spec.nullable) return null;
      if (missing || value === '') {
        if (spec.required && !(spec.keep_empty && value === '')) { add('is required'); return undefined; }
        if (spec.nullable && missing) return null;
        if (value === '' && spec.keep_empty) return '';
        return spec.default !== undefined ? spec.default : undefined;
      }
      if (typeof value !== 'string') { add('must be text'); return undefined; }
      const clean = value.trim();
      if (!clean) {
        if (spec.required && !spec.keep_empty) { add('is required'); return undefined; }
        return spec.keep_empty ? '' : (spec.default !== undefined ? spec.default : undefined);
      }
      if (spec.max_chars && chars(clean) > spec.max_chars) { add(`is too long (over ${spec.max_chars} characters)`); return undefined; }
      if (spec.pattern && !spec.pattern.test(clean)) { add('does not have the right form'); return undefined; }
      return clean;
    }
    case 'int': {
      if (missing) { if (spec.required) add('is required'); return undefined; }
      if (typeof value !== 'number' || !Number.isInteger(value)) { add('must be a whole number'); return undefined; }
      if ((spec.min !== undefined && value < spec.min) || (spec.max !== undefined && value > spec.max)) { add(`must be between ${spec.min} and ${spec.max}`); return undefined; }
      return value;
    }
    case 'time': {
      if (missing) return undefined;
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) { add('must be a time (milliseconds since 1970)'); return undefined; }
      return value;
    }
    case 'flag': {
      if (missing) { if (spec.required) add('is required'); return spec.default; }
      if (typeof value !== 'boolean') { add('must be true or false'); return undefined; }
      return value;
    }
    case 'enum': {
      if (missing) { if (spec.required) add('is required'); return spec.default; }
      if (!spec.options.includes(value)) { add(`must be one of ${spec.options.join(', ')}`); return undefined; }
      return value;
    }
    case 'list': {
      if (missing) {
        if (spec.required || spec.min_items) add(spec.min_items ? `needs at least ${spec.min_items}` : 'is required');
        return spec.omit_empty ? undefined : [];
      }
      if (!Array.isArray(value)) { add('must be a list'); return []; }
      if (spec.max_items && value.length > spec.max_items) { add(`has too many items (over ${spec.max_items})`, spec.large ? 'WORKFLOW_TOO_LARGE' : undefined); return []; }
      if (spec.min_items && value.length < spec.min_items) { add(`needs at least ${spec.min_items}`); return []; }
      // A bad item stays as a hole, so the indexes in the problems are the ones of the input; validateWorkflow() takes the holes out.
      const checked = value.map((item, i) => checkValue(spec.items, item, `${field}[${i}]`, problems));
      return spec.omit_empty && !checked.length ? undefined : checked;
    }
    case 'object': {
      if (missing) {
        if (spec.required) add('is required');
        return spec.nullable ? null : undefined;
      }
      if (!isObject(value)) { add('must be an object'); return undefined; }
      const out = {};
      for (const [name, child] of Object.entries(spec.fields)) {
        const clean = checkValue(child, value[name], field ? `${field}.${name}` : name, problems);
        if (clean !== undefined) out[name] = clean;
      }
      return out;
    }
    case 'variant': {
      if (!isObject(value)) { add('must be an object'); return undefined; }
      const kind = value[spec.on];
      if (typeof kind !== 'string' || !Object.prototype.hasOwnProperty.call(spec.cases, kind)) {
        problems.push({ field: field ? `${field}.${spec.on}` : spec.on, problem: `must be one of ${Object.keys(spec.cases).join(', ')}` });
        return undefined;
      }
      const clean = checkValue(spec.cases[kind], value, field, problems);
      return clean === undefined ? undefined : { ...clean, [spec.on]: kind };
    }
    default: throw new Error(`Unknown schema type ${spec.type}`);
  }
}

const URL_TEXT = /^https?:\/\/[^\s/]/i;
const templated = text => text.startsWith('{{');
function checkAddress(value, field, problems) {
  if (typeof value !== 'string' || !value) return;
  if (!URL_TEXT.test(value) && !templated(value)) problems.push({ field, problem: 'must be an http or https address' });
}
function hostOf(address) {
  try { return require('../services/browser-sites').normalizeHost(new URL(address).hostname); } catch { return null; }
}

// What the schema cannot say: the fields of a step by `do`, the names of the inputs and the site.
function crossCheck(clean, problems) {
  const add = (field, problem) => problems.push({ field, problem });
  checkAddress(clean.start_url, 'start_url', problems);
  if (clean.start_url && URL_TEXT.test(clean.start_url)) {
    const host = hostOf(clean.start_url);
    if (!host) add('start_url', 'is not a valid address');
    else if (!clean.site) clean.site = host;
    else {
      let site = null;
      try { site = require('../services/browser-sites').normalizeHost(clean.site); } catch { /* reported below */ }
      if (!site) add('site', 'is not a host');
      else if (site !== host) add('site', `must be the host of start_url (${host})`);
      else clean.site = site;
    }
  }

  const declared = new Map();
  (clean.vars || []).forEach((item, i) => {
    if (!item) return;
    if (declared.has(item.name)) add(`vars[${i}].name`, `"${item.name}" is used twice`);
    else declared.set(item.name, false);
  });

  const ids = new Set();
  const taken = new Set((clean.steps || []).map(item => item && item.id).filter(Boolean));
  let counter = 0;
  (clean.steps || []).forEach((item, i) => {
    if (!item) return;
    const at = `steps[${i}]`;
    if (!item.id) {
      do { counter += 1; } while (taken.has(`s${counter}`));
      item.id = `s${counter}`;
      taken.add(item.id);
    }
    if (ids.has(item.id)) add(`${at}.id`, `"${item.id}" is used twice`);
    ids.add(item.id);
    const uses = (value, field) => {
      for (const name of templateNames(value)) {
        if (declared.has(name)) declared.set(name, true);
        else add(field, `uses {{${name}}}, which is not a declared input`);
      }
    };
    if (item.do === 'go') { uses(item.url, `${at}.url`); checkAddress(item.url, `${at}.url`, problems); }
    if (item.do === 'type') uses(item.text, `${at}.text`);
    if (item.do === 'select') (item.values || []).forEach((value, j) => uses(value, `${at}.values[${j}]`));
    if (item.do === 'wait') {
      const given = ['text', 'selector', 'url'].filter(key => item.for && item.for[key]);
      if (given.length !== 1) add(`${at}.for`, 'needs exactly one of text, selector, url');
      else if (given[0] === 'text') uses(item.for.text, `${at}.for.text`);
    }
    if (item.do === 'press' && typeof item.key === 'string') {
      const mods = [...new Set(item.modifiers || [])];
      if (mods.length) item.modifiers = mods; else delete item.modifiers;
      if (!NAMED_KEYS.includes(item.key)) {
        if (chars(item.key) !== 1) add(`${at}.key`, `must be one of ${NAMED_KEYS.join(', ')} or one character`);
        else if (!mods.includes('Control') && !mods.includes('Meta')) add(`${at}.key`, 'a single character needs Control or Meta in modifiers');
      }
    }
    if (item.do !== 'type' && 'submit' in item) delete item.submit;
    if (item.do === 'type' && item.submit === false) delete item.submit;
    if (item.submits === false) delete item.submits;
  });
  for (const [name, used] of declared) if (!used) add('vars', `the input "${name}" is not used by any step`);
}

// Validates and normalises a workflow document: { workflow, problems }. `workflow` is the clean document (unknown keys dropped, strings trimmed,
// defaults filled in); problems is [] when it is valid, else every problem at once ({ field, problem }, a size problem also has code
// WORKFLOW_TOO_LARGE). The clock fields are kept when they are given; the store sets them.
// Takes the holes (items that failed) out of every list.
function compact(value) {
  if (Array.isArray(value)) return value.filter(item => item !== undefined).map(compact);
  if (isObject(value)) return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, compact(item)]));
  return value;
}

function validateWorkflow(input) {
  const problems = [];
  if (!isObject(input)) return { workflow: null, problems: [{ field: '(workflow)', problem: 'must be an object' }] };
  const clean = checkValue(SCHEMA, input, '', problems) || {};
  if (clean.id === undefined) delete clean.id;
  if (Array.isArray(clean.vars) && Array.isArray(clean.steps)) crossCheck(clean, problems);
  if (!problems.length && Buffer.byteLength(JSON.stringify(compact(clean)), 'utf8') > LIMITS.bytes) {
    problems.push({ field: '(workflow)', problem: `is larger than ${LIMITS.bytes / 1024} KiB`, code: 'WORKFLOW_TOO_LARGE' });
  }
  const ordered = {};
  for (const key of Object.keys(SCHEMA.fields)) if (key in clean) ordered[key] = compact(clean[key]);
  return { workflow: ordered, problems: problems.slice(0, 200) };
}

// The WorkflowError of a problem list: WORKFLOW_TOO_LARGE when every problem is a size, else INVALID_WORKFLOW with the message of the contract.
function problemsError(problems) {
  const large = problems.length > 0 && problems.every(item => item.code === 'WORKFLOW_TOO_LARGE');
  const lines = problems.slice(0, MAX_PROBLEMS).map(item => `${item.field}: ${item.problem}`);
  if (problems.length > MAX_PROBLEMS) lines.push(`... and ${problems.length - MAX_PROBLEMS} more`);
  const listed = problems.slice(0, MAX_PROBLEMS).map(({ field, problem }) => ({ field, problem }));
  if (large) {
    const first = problems[0];
    return new WorkflowError('WORKFLOW_TOO_LARGE', problems.length === 1 && first.field === '(workflow)' ? `The workflow ${first.problem}` : `The workflow has too many ${first.field}: ${first.problem}`, { problems: listed });
  }
  const message = problems.length === 1
    ? `${lines[0]} (the format: tcli browser workflow schema)`
    : `The workflow has ${problems.length} problems (the format: tcli browser workflow schema):\n  ${lines.join('\n  ')}`;
  return new WorkflowError('INVALID_WORKFLOW', message, { problems: listed });
}

module.exports = {
  LIMITS, WORKFLOW_ID, RUN_ID, VAR_NAME, STEP_KINDS, FIELD_STEPS, ERRORS, WorkflowError, templateNames, fill, validateWorkflow, problemsError, SCHEMA, EXAMPLE, NAMED_KEYS, MODIFIERS,
};
