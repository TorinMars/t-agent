'use strict';
// The browser workflow document: its limits, names and error codes, the template helpers, and (package S) the schema and the validation.
// See "The workflow document" in docs/design/browser-workflows.md. The constants and helpers here are final; `validateWorkflow`, `SCHEMA` and
// `EXAMPLE` are stubs until package S builds them (`validateWorkflow.stub` is true while it is a stub, so other packages' tests can skip).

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

// STUB (package S): validates and normalises a workflow document; returns { workflow, problems }.
function validateWorkflow(input) { return { workflow: input, problems: [] }; }
validateWorkflow.stub = true;

// STUBS (package S): the format description and the example, in the style of ENTRY_SCHEMA of services/browser-sites.js.
const SCHEMA = {};
const EXAMPLE = {};

module.exports = {
  LIMITS, WORKFLOW_ID, RUN_ID, VAR_NAME, STEP_KINDS, FIELD_STEPS, ERRORS, WorkflowError, templateNames, fill, validateWorkflow, SCHEMA, EXAMPLE,
};
