'use strict';
// Running a workflow step by step through the browser commands. The runner never touches the network or the page itself: every step is
// sent through `cmd`, which is the same command path as any `tcli browser` command (so the bridge, the gate and Stop apply).
// See "Finding an element and running" in docs/design/browser-workflows.md. Node built-ins only (tcli loads it).

const { locate } = require('./browser-workflow-locate');
const { fill } = require('./browser-workflow-schema');
const { hintFor } = require('./browser-error-hints');

const DEFAULT_STEP_TIMEOUT_MS = 8000;
const MAX_STEP_TIMEOUT_MS = 60000;
const POLL_MS = 700;
const PAGE_ELEMENTS = 40;
const FIELD_KINDS = ['type', 'select', 'check'];
// Exit codes of the runner's own failures (design 6.3); a command's failure keeps its own.
const OWN_EXIT = {
  WORKFLOW_TARGET_NOT_FOUND: 3, WORKFLOW_TARGET_AMBIGUOUS: 1, WORKFLOW_TARGET_UNSURE: 1, WORKFLOW_PAGE_CHANGED: 1,
  WORKFLOW_WAIT_TIMEOUT: 1, WORKFLOW_NEEDS_PERSON: 1, WORKFLOW_VAR_MISSING: 1, INVALID_WORKFLOW: 1,
};
// After these the page cannot be read (the read is refused) or reading is pointless.
const NO_PAGE_READ = new Set(['STOPPED_BY_USER', 'SITE_NOT_ALLOWED', 'WAITING_FOR_USER', 'TAB_HANDED_TO_OTHER', 'TAB_NOT_FOUND', 'TAB_NOT_ALLOWED',
  'BROWSER_NOT_CONNECTED', 'BROWSER_TIMEOUT', 'ACTION_DENIED', 'ACTION_TIMEOUT']);
const OUTCOME_OF = {
  STOPPED_BY_USER: 'stopped', ACTION_DENIED: 'denied', ACTION_TIMEOUT: 'denied',
  WORKFLOW_NEEDS_PERSON: 'needs_person', SITE_NOT_ALLOWED: 'needs_person', WAITING_FOR_USER: 'needs_person',
};

const defaultText = step => {
  try { return require('./browser-workflow-text').stepText(step); } catch { return step.do; }
};
const sleepDefault = ms => new Promise(resolve => setTimeout(resolve, ms));

// The part of an address pattern before its first `*`.
const patternHead = pattern => String(pattern).split('*')[0];

// Is the field of a `manual` step already filled (by the person or the browser's password manager)?
function isFilled(element) {
  if (!element) return false;
  if (element.checked === true) return true;
  if (typeof element.value !== 'string' || !element.value) return false;
  const redacted = /^<redacted:(\d+)>$/.exec(element.value);
  return redacted ? Number(redacted[1]) > 0 : true;
}

// The input values of a run: the defaults of the workflow, then the given ones. Returns { values, missing }.
function resolveValues(workflow, given) {
  const values = {};
  const missing = [];
  for (const variable of workflow.vars || []) {
    if (given && Object.prototype.hasOwnProperty.call(given, variable.name) && given[variable.name] != null) values[variable.name] = String(given[variable.name]);
    else if (variable.default !== undefined && variable.default !== null) values[variable.name] = String(variable.default);
    else missing.push(variable.name);
  }
  return { values, missing };
}

function stepTimeout(step, stepTimeoutMs) {
  const value = Number.isFinite(step.timeout_ms) ? step.timeout_ms : Number.isFinite(stepTimeoutMs) ? stepTimeoutMs : DEFAULT_STEP_TIMEOUT_MS;
  return Math.min(Math.max(1, value), MAX_STEP_TIMEOUT_MS);
}

async function runWorkflow({
  workflow, values: given = {}, from = 1, until, tabId = null, keep = false, dryRun = false, stepTimeoutMs = null,
  cmd, onStep, report, textOf = defaultText, now = Date.now, sleep = sleepDefault,
} = {}) {
  const steps = (workflow && Array.isArray(workflow.steps)) ? workflow.steps : [];
  const total = steps.length;
  const first = Math.max(1, Math.floor(from) || 1);
  const last = Math.min(total, until === undefined || until === null ? total : Math.floor(until));
  const started = now();
  const text = step => { try { return String(textOf(step)); } catch { return step.do; } };
  const { values, missing } = resolveValues(workflow, given);
  const unknownStep = steps.findIndex(step => !step || typeof step !== 'object');

  const stepsOut = [];
  let runId = null;
  let tab = tabId;
  let lastElements = null;   // the last interactive snapshot: the page of a failure report
  let lastPage = null;

  const failedOf = (n, code, message, { exit, hint } = {}) => ({
    n, id: n && steps[n - 1] ? steps[n - 1].id : null, code, message: String(message || code),
    hint: hint !== undefined ? hint : (hintFor(code) || undefined),
    exit: Number.isInteger(exit) ? exit : (OWN_EXIT[code] || 1),
  });
  const safeReport = async message => {
    if (typeof report !== 'function') return null;
    try { return await report(message); } catch { return null; }
  };
  const label = n => {
    const out = { name: String(workflow.name || '').slice(0, 60), step: n, of: total };
    if (typeof runId === 'string' && runId) out.run_id = runId;
    return out;
  };
  const send = (n, method, params = {}, options) => cmd(method, {
    ...params, ...(tab !== null && tab !== undefined && method !== 'tabs.open' ? { tab_id: tab } : {}), workflow: label(n),
  }, options || {});

  if (missing.length) {
    return {
      ok: false, outcome: 'failed', run_id: null, tab_id: tab, steps: [], failed: failedOf(0, 'WORKFLOW_VAR_MISSING', `These inputs have no value: ${missing.join(', ')}`),
      page: null, remaining: [], duration_ms: now() - started, dry_run: dryRun || undefined,
    };
  }
  if (unknownStep >= 0 || first > last) {
    return {
      ok: false, outcome: 'failed', run_id: null, tab_id: tab, steps: [], page: null, remaining: [], duration_ms: now() - started,
      failed: failedOf(0, 'INVALID_WORKFLOW', first > last ? `There is no step ${first} to ${last} to run` : 'A step is not an object'),
    };
  }

  // Take one interactive snapshot and keep its page for a failure report.
  async function snapshot(n) {
    const answer = await send(n, 'page.snapshot', { filter: 'interactive' });
    lastElements = Array.isArray(answer && answer.elements) ? answer.elements : [];
    lastPage = { url: (answer && answer.url) || '', title: (answer && answer.title) || '' };
    return lastElements;
  }

  // Find the element of a step: snapshot, locate, ask page.query once per round when the locator wants it, repeat every 700 ms until the timeout.
  async function find(n, step, timeoutMs) {
    const kind = step.do;
    const deadline = now() + timeoutMs;
    for (;;) {
      const elements = await snapshot(n);
      let found = locate(step.target, elements, { kind });
      if (!found.ok && found.need_query && step.target && step.target.selector) {
        const answer = await send(n, 'page.query', { selector: step.target.selector, all: true, limit: 3 });
        found = locate(step.target, elements, { kind, queried: Array.isArray(answer && answer.elements) ? answer.elements : [] });
      }
      if (found.ok) return found;
      if (now() + POLL_MS > deadline) return found;
      await sleep(POLL_MS);
    }
  }

  const targetKindText = step => {
    const target = step.target || {};
    return target.role || target.tag || 'element';
  };
  const notFoundMessage = (n, step, found) => {
    const target = step.target || {};
    const what = `${targetKindText(step)}${target.name ? ` named "${String(target.name).slice(0, 60)}"` : ''}`;
    if (found.code === 'WORKFLOW_TARGET_AMBIGUOUS') return `Step ${n} of ${total}: ${found.count} elements match the ${what}`;
    if (found.code === 'WORKFLOW_TARGET_UNSURE') return `Step ${n} of ${total}: the ${targetKindText(step)} was found only by its place in the page; a ${step.do === 'press' ? 'key press' : 'click'} is not done on a guess`;
    return `Step ${n} of ${total}: no ${what} is on the page`;
  };

  // The acting command of a located step.
  const actingCommand = (step, ref) => {
    const target = { ref };
    switch (step.do) {
      case 'click': return ['input.click', { target, ...(step.button && step.button !== 'left' ? { button: step.button } : {}), ...(step.count > 1 ? { count: step.count } : {}) }];
      case 'type': return ['input.type', { target, text: fill(step.text, values), ...(step.clear === false ? {} : { clear: true }), ...(step.submit ? { submit: true } : {}) }];
      case 'select': return ['input.select', { target, values: (step.values || []).map(value => fill(value, values)) }];
      case 'check': return ['input.check', { target, checked: step.checked !== false }];
      default: return null;
    }
  };

  // The address check after a step.
  async function checkAddress(n, step, timeoutMs) {
    const head = patternHead(fill(step.expect_url, values));
    if (!head) return;
    try {
      await send(n, 'page.wait', { url_includes: head, timeout_ms: timeoutMs }, { timeoutMs: timeoutMs + 5000 });
    } catch (error) {
      if (!error || error.code !== 'TIMEOUT') throw error;
      let url = '';
      try { await snapshot(n); url = lastPage.url; } catch { /* the message then has no address */ }
      const err = new Error(`After step ${n} the page is ${url || 'not where it should be'}, not ${step.expect_url}`);
      err.code = 'WORKFLOW_PAGE_CHANGED';
      throw err;
    }
  }

  // ── A dry run: what each step would look for, on the page the tab shows now. ──
  if (dryRun) {
    const out = [];
    let elements = null;
    const needsElement = step => ['click', 'type', 'select', 'check', 'manual'].includes(step.do) && step.target;
    if (tab !== null && tab !== undefined && steps.slice(first - 1, last).some(needsElement)) {
      try { elements = await snapshot(first); } catch (error) {
        return {
          ok: false, outcome: 'failed', dry_run: true, values, run_id: null, tab_id: tab, steps: [], page: null, remaining: [], duration_ms: now() - started,
          failed: failedOf(first, error.code || 'INTERNAL', error.message, { exit: error.exit, hint: error.hint }),
        };
      }
    }
    for (let n = first; n <= last; n += 1) {
      const step = steps[n - 1];
      const row = { n, id: step.id, text: text(step), state: 'no_target', by: null };
      if (needsElement(step)) {
        if (elements === null) row.state = 'not_checked';
        else {
          let found = locate(step.target, elements, { kind: step.do });
          if (!found.ok && found.need_query && step.target.selector) {
            try {
              const answer = await send(n, 'page.query', { selector: step.target.selector, all: true, limit: 3 });
              found = locate(step.target, elements, { kind: step.do, queried: Array.isArray(answer && answer.elements) ? answer.elements : [] });
            } catch { /* the snapshot answer stands */ }
          }
          if (found.ok) { row.state = 'found'; row.by = found.by; } else row.state = { WORKFLOW_TARGET_AMBIGUOUS: 'ambiguous', WORKFLOW_TARGET_UNSURE: 'unsure' }[found.code] || 'not_found';
        }
      }
      out.push(row);
    }
    return { ok: true, dry_run: true, outcome: 'ok', values, run_id: null, tab_id: tab, steps: out, failed: null, page: null, remaining: [], duration_ms: now() - started };
  }

  // ── A real run. ──
  const startAnswer = await safeReport({ type: 'start', steps_total: total, vars: Object.keys(given || {}).filter(name => (workflow.vars || []).some(v => v.name === name)), from: first });
  if (startAnswer && typeof startAnswer.run_id === 'string') runId = startAnswer.run_id;

  let done = first - 1;
  let failure = null;
  let n = first;
  const timeoutMs = step => stepTimeout(step, stepTimeoutMs);
  const finishStep = (step, state, by, began) => {
    const row = { n, id: step.id, text: text(step), state, by: by || null, ms: now() - began };
    stepsOut.push(row);
    if (typeof onStep === 'function') { try { onStep({ n, of: total, state, text: row.text, by: row.by, ms: row.ms }); } catch { /* a display error never stops a run */ } }
  };

  for (; n <= last && !failure; n += 1) {
    const step = steps[n - 1];
    const began = now();
    await safeReport({ type: 'step', step: n });
    let by = null;
    try {
      const limit = timeoutMs(step);
      if (step.do === 'go') {
        const url = fill(step.url, values);
        if ((tab === null || tab === undefined) && n === first) {
          const answer = await send(n, 'tabs.open', { url, ...(keep ? { keep: true } : {}) });
          tab = answer && answer.tab ? answer.tab.tab_id : null;
          by = 'open';
        } else await send(n, 'tabs.navigate', { url, wait: 'load' }, { timeoutMs: limit + 20000 });
      } else {
        if (tab === null || tab === undefined) {
          // The first step is not a `go` (--from) and no tab was given: open the workflow's start address.
          const answer = await send(n, 'tabs.open', { url: fill(workflow.start_url || '', values), ...(keep ? { keep: true } : {}) });
          tab = answer && answer.tab ? answer.tab.tab_id : null;
        }
        if (step.do === 'press') {
          await send(n, 'input.press', { key: step.key, ...(Array.isArray(step.modifiers) && step.modifiers.length ? { modifiers: step.modifiers } : {}) });
        } else if (step.do === 'wait') {
          const wait = step.for || {};
          const params = { timeout_ms: limit };
          if (wait.text !== undefined) params.text = fill(wait.text, values);
          else if (wait.selector !== undefined) params.selector = fill(wait.selector, values);
          else if (wait.url !== undefined) params.url_includes = patternHead(fill(wait.url, values));
          try { await send(n, 'page.wait', params, { timeoutMs: limit + 5000 }); } catch (error) {
            if (error && error.code === 'TIMEOUT') {
              const what = params.text !== undefined ? `the text "${params.text}"` : params.selector !== undefined ? `the element ${params.selector}` : `the address ${wait.url}`;
              const err = new Error(`Step ${n} of ${total}: ${what} did not appear in ${Math.round(limit / 1000)} s`);
              err.code = 'WORKFLOW_WAIT_TIMEOUT';
              throw err;
            }
            throw error;
          }
        } else if (step.do === 'manual') {
          if (step.target) {
            const found = await find(n, step, limit);
            if (!found.ok) { const err = new Error(notFoundMessage(n, step, found)); err.code = found.code; throw err; }
            const element = lastElements.find(item => item.ref === found.ref);
            if (!isFilled(element)) { const err = new Error(`Step ${n} of ${total} needs the person: ${step.target.name ? `the field "${String(step.target.name).slice(0, 60)}" is` : 'a field is'} filled by them`); err.code = 'WORKFLOW_NEEDS_PERSON'; throw err; }
          } else { const err = new Error(`Step ${n} of ${total} needs the person: ${step.note ? String(step.note).slice(0, 120) : 'they do this step'}`); err.code = 'WORKFLOW_NEEDS_PERSON'; throw err; }
        } else if (['click', ...FIELD_KINDS].includes(step.do)) {
          let found = await find(n, step, limit);
          if (!found.ok) { const err = new Error(notFoundMessage(n, step, found)); err.code = found.code; throw err; }
          by = found.by;
          const [method, params] = actingCommand(step, found.ref);
          try { await send(n, method, params); } catch (error) {
            if (!error || error.code !== 'REF_NOT_FOUND') throw error;
            // The ref went stale between the snapshot and the action: the same rules, one more time.
            found = await find(n, step, limit);
            if (!found.ok) { const err = new Error(notFoundMessage(n, step, found)); err.code = found.code; throw err; }
            by = found.by;
            const [method2, params2] = actingCommand(step, found.ref);
            await send(n, method2, params2);
          }
        } else {
          const err = new Error(`Step ${n} has an unknown kind "${String(step.do).slice(0, 20)}"`);
          err.code = 'INVALID_WORKFLOW';
          throw err;
        }
      }
      if (step.expect_url && step.do !== 'manual') await checkAddress(n, step, limit);
      done = n;
      finishStep(step, 'done', by, began);
    } catch (error) {
      const code = (error && typeof error.code === 'string' && error.code) || 'INTERNAL';
      failure = failedOf(n, code, error && error.message, { exit: error && error.exit, hint: error && error.hint });
      finishStep(step, 'failed', by, began);
    }
  }

  let page = null;
  const remaining = [];
  if (failure) {
    for (let i = failure.n; i <= last; i += 1) remaining.push({ n: i, text: text(steps[i - 1]) });
    if (!NO_PAGE_READ.has(failure.code)) {
      // A locator failure or a failed address check already has a snapshot; any other failure reads one (a failing read is ignored).
      if (!/^WORKFLOW_(TARGET_|PAGE_CHANGED)/.test(failure.code) || !lastElements) {
        try { await snapshot(failure.n); } catch { /* no page in the report */ }
      }
      if (lastElements) {
        page = {
          url: lastPage.url, title: lastPage.title, total: lastElements.length,
          elements: lastElements.slice(0, PAGE_ELEMENTS).map(element => ({ ref: element.ref, role: element.role || element.tag || '', name: String(element.name || element.text || '').slice(0, 80) })),
        };
      }
    }
  }
  const outcome = failure ? (OUTCOME_OF[failure.code] || 'failed') : 'ok';
  await safeReport({
    type: 'end', outcome, steps_done: done,
    failed: failure ? { step: failure.n, code: failure.code, message: failure.message.slice(0, 200) } : null,
  });
  return { ok: !failure, outcome, run_id: runId, tab_id: tab, steps: stepsOut, failed: failure, page, remaining, duration_ms: now() - started };
}

module.exports = { runWorkflow, isFilled, resolveValues };
