'use strict';
// `tcli browser workflow list | show | make | save | rm | run | runs | schema` ("The command" in docs/design/browser-workflows.md): run again what was
// recorded. list, show, make, save, rm and runs ask the relay (routes/browser-workflows.js, mounted under /api/tcli/browser); `run` glues the runner of
// lib/browser-workflow-run.js to the same `cmd` every tcli browser command uses (so the bridge, the gate and Stop apply to every step), reports the run to
// the server and prints the steps. `schema` needs no T-Agent terminal.
// `h` is the helper set of scripts/tcli.js; `tools` are the helpers of scripts/tcli-browser.js ({ cmd, request, print, common, timeoutOf, prune, oneLine,
// quote }). `deps` lets a test hand in a fake runner and schema. Returns command specs ({ values, bools, multi, run(ctx, flags, positional) }).
// Node built-ins only.
const fs = require('node:fs');
const path = require('node:path');
const { hintFor } = require('../lib/browser-error-hints');

// After these the person decided or has to decide: no recipe for finishing by hand is printed.
const PERSON_CODES = new Set(['STOPPED_BY_USER', 'ACTION_DENIED', 'ACTION_TIMEOUT', 'SITE_NOT_ALLOWED', 'WAITING_FOR_USER', 'TAB_HANDED_TO_OTHER']);
const SOURCES = ['user', 'agent', 'all'];
const LEFT_OUT = new Set(['OTHER_TABS', 'SECRET_FIELD', 'STEPS_CUT']);
const PAGE_LINE = 110;

function createWorkflowCommands(h, tools, deps = {}) {
  const { CliError, usage, EXIT } = h;
  const { cmd, request, print, common, timeoutOf, oneLine, quote } = tools;
  const runWorkflow = deps.runWorkflow || ((...args) => require('../lib/browser-workflow-run').runWorkflow(...args));
  const getSchema = () => deps.schema || require('../lib/browser-workflow-schema');

  const call = (ctx, method, route, body) => request(ctx.relay(), method, `/browser/workflows${route}`, body === undefined ? {} : { body });
  const idOf = (positional, text) => {
    if (positional.length !== 1) throw usage(`Usage: tcli browser workflow ${text}`);
    return encodeURIComponent(positional[0]);
  };
  const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
  const pad2 = n => String(n).padStart(2, '0');
  const stamp = ms => {
    const date = new Date(Number(ms));
    return Number.isFinite(date.getTime()) && Number(ms) > 0 ? `${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}` : '-';
  };
  const wholeNumber = (value, name) => {
    if (value === undefined) return undefined;
    if (!/^\d+$/.test(String(value)) || Number(value) < 1) throw usage(`${name} must be a whole number of at least 1`);
    return Number(value);
  };
  const inputsText = (vars, values) => (vars || []).map(item => {
    const value = values ? values[item.name] : item.default;
    return value === undefined || value === null ? `${item.name} (no default)` : `${item.name} = ${quote(oneLine(value, 60))}`;
  }).join(' · ');
  const stepWord = n => plural(n, 'step');
  const secondsText = ms => (ms < 10000 ? (ms / 1000).toFixed(1) : String(Math.round(ms / 1000)));

  // ── How a run is told ──
  const outcomeWord = run => {
    const at = run.failed && run.failed.step ? ` at step ${run.failed.step}` : '';
    switch (run.outcome) {
      case 'ok': return 'done';
      case 'running': return 'running';
      case 'stopped': return `stopped${at}`;
      case 'denied': return `denied${at}`;
      case 'needs_person': return `needs the person${at}`;
      default: return `failed${at}`;
    }
  };
  const runLine = run => {
    const engine = (run.engine && run.engine.name) || '-';
    const session = (run.session && run.session.name) || '-';
    const progress = run.outcome === 'ok' || run.outcome === 'running'
      ? `${outcomeWord(run)}  ${run.outcome === 'running' && run.live && run.live.step ? run.live.step - 1 : run.steps_done || 0}/${run.steps_total}`
      : `${outcomeWord(run)}${run.failed && run.failed.code ? `: ${run.failed.code}` : ''}`;
    return `${run.id}  ${stamp(run.started_at)}  ${engine}  ${session}  ${progress}`;
  };
  const summaryLine = item => {
    const run = item.last_run;
    const last = run ? `last run: ${outcomeWord(run)}, ${stamp(run.started_at)}${run.engine && run.engine.name ? ` on ${run.engine.name}` : ''}` : 'not run yet';
    return `${item.id}  ${item.site || '-'}  ${stepWord(item.steps)}  ${plural((item.vars || []).length, 'input')}  ${oneLine(item.name, 80)}  (${last})`;
  };
  const stepRows = (workflow, texts) => (workflow.steps || []).map((step, index) => {
    const marks = [];
    if (step.submit || step.submits) marks.push('submits the form');
    if (step.expect_url) marks.push(`then the page is ${oneLine(step.expect_url, 100)}`);
    // The title a mark gave the step (`note`; a manual step's note is its instruction and is in its sentence).
    const title = step.note && step.do !== 'manual' ? `[${oneLine(step.note, 60)}] ` : '';
    return `${String(index + 1).padStart(2)} ${title}${oneLine((texts && texts[index]) || step.do, 160)}${marks.length ? `  (${marks.join('; ')})` : ''}`;
  });

  // ── list, show, make, save, rm, runs ──
  const list = {
    values: ['site'],
    async run(ctx, flags, positional) {
      if (positional.length) throw usage('Usage: tcli browser workflow list [--site S] [--json]');
      const answer = await call(ctx, 'GET', flags.site ? `?site=${encodeURIComponent(flags.site)}` : '');
      return print(ctx, flags, answer, result => {
        const workflows = (result && result.workflows) || [];
        return workflows.length ? workflows.map(summaryLine).join('\n') : 'No workflows (make one from a recording: tcli browser workflow make <recording id> --name N)';
      });
    },
  };

  const show = {
    async run(ctx, flags, positional) {
      const id = idOf(positional, 'show <id> [--json]');
      const answer = await call(ctx, 'GET', `/${id}`);
      if (flags.json) { ctx.out(JSON.stringify(answer.workflow, null, 2)); return EXIT.ok; } // the stored document: edit it and `workflow save` it
      let runs = [];
      try { runs = ((await call(ctx, 'GET', `/${id}/runs`)) || {}).runs || []; } catch { /* the runs are a nicety */ }
      const workflow = answer.workflow;
      const lines = [
        `${workflow.name} (${workflow.id})`,
        `${workflow.site || '-'} · starts at ${workflow.start_url} · version ${workflow.version}`,
      ];
      if (workflow.description) lines.push(oneLine(workflow.description, 300));
      lines.push('Steps:', ...stepRows(workflow, answer.texts));
      for (const warning of workflow.warnings || []) lines.push(`Warning: ${oneLine(warning, 300)}`);
      lines.push(workflow.vars && workflow.vars.length ? `Inputs: ${inputsText(workflow.vars)}` : 'Inputs: none');
      lines.push(runs.length ? 'Last runs:' : 'Last runs: none yet', ...runs.slice(0, 3).map(run => `  ${runLine(run)}`));
      ctx.out(lines.join('\n'));
      return EXIT.ok;
    },
  };

  const make = {
    values: ['name', 'description', 'source'], bools: ['dry-run'],
    async run(ctx, flags, positional) {
      const text = 'make <recording id> --name N [--description D] [--source user|agent|all] [--dry-run] [--json]';
      if (positional.length !== 1) throw usage(`Usage: tcli browser workflow ${text}`);
      if (!flags.name && !flags['dry-run']) throw usage('make needs --name N (a short name for the workflow), or --dry-run to look first');
      if (flags.source !== undefined && !SOURCES.includes(flags.source)) throw usage(`--source is one of ${SOURCES.join(', ')}`);
      const body = { recording_id: positional[0], ...(flags.name ? { name: flags.name } : {}), ...(flags.description !== undefined ? { description: flags.description } : {}), ...(flags.source ? { source: flags.source } : {}), ...(flags['dry-run'] ? { dry_run: true } : {}) };
      const answer = await call(ctx, 'POST', '/make', body);
      return print(ctx, flags, answer, result => {
        const workflow = result.workflow || {};
        const counts = `${stepWord((workflow.steps || []).length)}, ${plural((workflow.vars || []).length, 'input')}`;
        const lines = [result.saved ? `Saved ${workflow.id} on ${workflow.site || '-'}: ${counts}` : `Would make: ${counts} (nothing saved)`];
        lines.push(...stepRows(workflow, result.texts));
        if (workflow.vars && workflow.vars.length) lines.push(`Inputs: ${inputsText(workflow.vars)}`);
        const warnings = result.warnings || [];
        const line = (label, group) => group.length && lines.push(`${label}: ${group.map(item => `${item.step ? `step ${item.step}: ` : ''}${oneLine(item.message, 200)}`).join(' · ')}`);
        line('Left out', warnings.filter(item => LEFT_OUT.has(item.code)));
        line('Note', warnings.filter(item => !LEFT_OUT.has(item.code)));
        if (result.saved) lines.push(`Check it: tcli browser workflow run ${workflow.id} --dry-run`);
        return lines.join('\n');
      });
    },
  };

  const save = {
    async run(ctx, flags, positional) {
      if (positional.length !== 1) throw usage('Usage: tcli browser workflow save <file.json> [--json]');
      let workflow;
      try { workflow = JSON.parse(fs.readFileSync(path.resolve(ctx.cwd, positional[0]), 'utf8')); } catch (error) {
        throw usage(error instanceof SyntaxError ? `${positional[0]} is not valid JSON: ${error.message}` : `Cannot read ${positional[0]}: ${error.code || error.message}`);
      }
      if (!workflow || typeof workflow !== 'object' || Array.isArray(workflow)) throw usage(`${positional[0]} must hold one workflow object (the format: tcli browser workflow schema)`);
      const answer = await call(ctx, 'POST', '', { workflow });
      return print(ctx, flags, answer, result => `Saved ${result.workflow.id} ${quote(oneLine(result.workflow.name, 80))}: ${stepWord((result.workflow.steps || []).length)}, ${plural((result.workflow.vars || []).length, 'input')} (version ${result.workflow.version})`);
    },
  };

  const rm = {
    bools: ['yes'],
    async run(ctx, flags, positional) {
      const id = idOf(positional, 'rm <id> --yes');
      if (!flags.yes) throw usage('rm needs --yes (it deletes the workflow for good, on every linked device)');
      return print(ctx, flags, await call(ctx, 'DELETE', `/${id}`), answer => `Removed ${answer.id} (on every linked device)`);
    },
  };

  const runs = {
    async run(ctx, flags, positional) {
      const id = idOf(positional, 'runs <id> [--json]');
      return print(ctx, flags, await call(ctx, 'GET', `/${id}/runs`), answer => {
        const items = (answer && answer.runs) || [];
        return items.length ? items.map(runLine).join('\n') : 'No runs yet';
      });
    },
  };

  // ── schema (no T-Agent terminal needed) ──
  const typeText = spec => {
    switch (spec.type) {
      case 'text': return `${spec.max_chars ? `text, at most ${spec.max_chars} characters` : 'text'}${spec.nullable ? ', or null' : ''}`;
      case 'int': return `whole number${spec.min !== undefined && spec.max !== undefined ? ` from ${spec.min} to ${spec.max}` : ''}`;
      case 'flag': return 'true or false';
      case 'time': return 'time (ms since 1970)';
      case 'enum': return (spec.options || []).join(' or ');
      case 'object': return 'object';
      case 'variant': return `object; its "${spec.on}" picks the kind`;
      case 'list': return `list of ${spec.items && spec.items.type === 'object' ? 'objects' : spec.items && spec.items.type === 'variant' ? 'objects' : spec.items ? typeText(spec.items) : 'values'}${spec.max_items ? ` (at most ${spec.max_items})` : ''}`;
      default: return String(spec.type || 'value');
    }
  };
  function schemaLines(fields, indent = '  ') {
    const lines = [];
    for (const [name, spec] of Object.entries(fields || {})) {
      lines.push(`${`${indent}${name}${spec.required ? ' *' : ''}`.padEnd(24)} ${typeText(spec)}${spec.description ? `: ${spec.description}` : ''}`);
      const inner = spec.type === 'list' ? spec.items : spec;
      if (!inner) continue;
      if (inner.type === 'object') lines.push(...schemaLines(inner.fields, `${indent}  `));
      else if (inner.type === 'variant') {
        for (const [kind, shape] of Object.entries(inner.cases || {})) {
          lines.push(`${indent}  ${inner.on} = ${kind}${shape.description ? `: ${shape.description}` : ''}`);
          lines.push(...schemaLines(shape.fields, `${indent}    `));
        }
      }
    }
    return lines;
  }
  const schemaCommand = {
    async run(ctx, flags, positional) {
      if (positional.length) throw usage('Usage: tcli browser workflow schema [--json]');
      const { SCHEMA, EXAMPLE, LIMITS } = getSchema();
      if (flags.json) { ctx.out(JSON.stringify({ schema: SCHEMA, example: EXAMPLE }, null, 2)); return EXIT.ok; }
      const lines = ['A browser workflow (tcli browser workflow save <file.json>). * = required.', SCHEMA.description || '', '', ...schemaLines(SCHEMA.fields)];
      if (LIMITS) lines.push('', `Limits: ${LIMITS.workflows} workflows, ${LIMITS.steps} steps and ${LIMITS.vars} inputs each, ${Math.round(LIMITS.bytes / 1024)} KiB per workflow.`);
      lines.push('', 'Example:', JSON.stringify(EXAMPLE, null, 2));
      ctx.out(lines.join('\n'));
      return EXIT.ok;
    },
  };

  // ── run ──
  // The inputs given: --vars file.json (an object of name: value) first, then every --var name=value (it wins).
  function givenValues(ctx, flags) {
    const given = {};
    if (flags.vars !== undefined) {
      let data;
      try { data = JSON.parse(fs.readFileSync(path.resolve(ctx.cwd, flags.vars), 'utf8')); } catch (error) {
        throw usage(error instanceof SyntaxError ? `${flags.vars} is not valid JSON: ${error.message}` : `Cannot read ${flags.vars}: ${error.code || error.message}`);
      }
      if (!data || typeof data !== 'object' || Array.isArray(data)) throw usage('--vars needs a JSON object of name: value');
      for (const [name, value] of Object.entries(data)) {
        if (typeof value !== 'string' && typeof value !== 'number') throw usage(`--vars: the value of "${name}" must be text or a number`);
        given[name] = String(value);
      }
    }
    for (const pair of flags.var || []) {
      const at = pair.indexOf('=');
      if (at < 1) throw usage(`--var needs name=value, not "${oneLine(pair, 40)}"`);
      given[pair.slice(0, at)] = pair.slice(at + 1);
    }
    return given;
  }

  // The adapter between the runner's `cmd` and tcli's: a failure becomes { code, message, exit, hint }.
  const adapt = (ctx, flags) => async (method, params, options = {}) => {
    try { return await cmd(ctx, method, { ...(flags.browser ? { browser_id: flags.browser } : {}), ...params }, { timeoutMs: options.timeoutMs, workflow: true }); } catch (error) {
      if (!(error instanceof CliError)) throw error;
      const code = error.body && typeof error.body.error === 'string' ? error.body.error : undefined;
      const message = code && error.message.endsWith(` (${code})`) ? error.message.slice(0, -(code.length + 3)) : error.message;
      throw Object.assign(new Error(message), { code, exit: error.exit, hint: (error.body && error.body.hint) || hintFor(code) || undefined });
    }
  };

  const joinNumbers = numbers => (numbers.length < 2 ? numbers.join('') : `${numbers.slice(0, -1).join(', ')} and ${numbers.at(-1)}`);
  const targetText = step => {
    let text = '';
    try { text = require('../lib/browser-workflow-text').targetText(step.target); } catch { /* the fallback below */ }
    if (text) return text;
    const target = step.target || {};
    return `${target.role || target.tag || 'element'}${target.name ? ` ${quote(oneLine(target.name, 40))}` : ''}`;
  };
  const STATE_WORDS = { found: 'found', not_found: 'not found', ambiguous: 'ambiguous', unsure: 'unsure', not_checked: 'not checked' };

  function dryText(result, workflow) {
    const values = result.values || {};
    const lines = [`Dry run: ${(workflow.vars || []).length ? inputsText(workflow.vars, values) : 'no inputs'}`];
    const width = String((result.steps || []).at(-1) ? result.steps.at(-1).n : 1).length;
    const bare = [];
    for (const row of result.steps || []) {
      if (row.state === 'no_target') { bare.push(row.n); continue; }
      const step = workflow.steps[row.n - 1] || {};
      lines.push(` ${String(row.n).padStart(width)} ${(STATE_WORDS[row.state] || row.state).padEnd(12)}${targetText(step)}${row.state === 'not_found' ? '   (on this page now)' : ''}`);
    }
    if (bare.length) lines.push(`${bare.length === 1 ? 'Step' : 'Steps'} ${joinNumbers(bare)} ${bare.length === 1 ? 'has' : 'have'} no element to look for.`);
    if ((result.steps || []).some(row => row.state === 'not_checked')) lines.push(`Nothing was looked for on a page: add --tab T (a tab you may use, showing the page the workflow starts on) to check the elements.`);
    return lines.join('\n');
  }

  function failureLines(result, workflow) {
    const failed = result.failed;
    const lines = [];
    const page = result.page;
    if (page) {
      lines.push(`Page: ${oneLine(page.url, 160)}${page.title ? ` · ${quote(oneLine(page.title, 80))}` : ''}`);
      let row = '';
      const shown = page.elements || [];
      const flush = () => { if (row) lines.push(` ${row}`); row = ''; };
      for (const element of shown) {
        const label = `${element.ref} ${element.role || 'element'}${element.name ? ` ${quote(oneLine(element.name, 40))}` : ''}`;
        if (row && row.length + label.length > PAGE_LINE) flush();
        row += `${row ? '   ' : ''}${label}`;
      }
      const more = (Number.isFinite(page.total) ? page.total : shown.length) - shown.length;
      if (more > 0) row += `${row ? '   ' : ''}... ${more} more`;
      flush();
    }
    if (!PERSON_CODES.has(failed.code) && result.remaining && result.remaining.length) {
      lines.push('Left to do:', ...result.remaining.map(item => ` ${item.n} ${item.text}`));
      if (failed.n < workflow.steps.length && failed.n > 0) lines.push(`Then, for the rest: tcli browser workflow run ${workflow.id} --from ${failed.n + 1}${result.tab_id !== null && result.tab_id !== undefined ? ` --tab ${result.tab_id}` : ''}`);
    }
    return lines;
  }

  const runCommand = {
    values: ['vars', 'from', 'until'], multi: ['var'], bools: ['dry-run', 'keep'],
    async run(ctx, flags, positional) {
      const id = idOf(positional, 'run <id> [--var name=value] [--vars file.json] [--dry-run] [--from N] [--until N] [--tab T] [--keep] [--timeout MS] [--json]');
      const given = givenValues(ctx, flags);
      const from = wholeNumber(flags.from, '--from');
      const until = wholeNumber(flags.until, '--until');
      if (from !== undefined && until !== undefined && from > until) throw usage('--from is after --until');
      const stepTimeoutMs = timeoutOf(flags);
      const tabId = common(flags).tab_id;
      const answer = await call(ctx, 'GET', `/${id}`);
      const workflow = answer.workflow;
      const known = new Set((workflow.vars || []).map(item => item.name));
      for (const name of Object.keys(given)) {
        if (!known.has(name)) throw usage(`This workflow has no input "${oneLine(name, 40)}"; ${known.size ? `its inputs are ${[...known].join(', ')}` : 'it has no inputs'}`);
      }
      const total = workflow.steps.length;
      if (from > total) throw usage(`--from ${from}: the workflow has only ${stepWord(total)}`);
      const sentences = new Map((workflow.steps || []).map((step, index) => [step.id, answer.texts && answer.texts[index]]));
      const textOf = step => {
        if (sentences.get(step.id)) return sentences.get(step.id);
        try { return require('../lib/browser-workflow-text').stepText(step); } catch { return step.do; }
      };
      const options = { workflow, values: given, from, until, tabId: tabId === undefined ? null : tabId, stepTimeoutMs: stepTimeoutMs === undefined ? null : stepTimeoutMs, cmd: adapt(ctx, flags), textOf };

      if (flags['dry-run']) {
        const result = await runWorkflow({ ...options, dryRun: true });
        if (!result.failed) {
          ctx.out(flags.json
            ? JSON.stringify({ dry_run: true, values: result.values, steps: result.steps.map(row => ({ n: row.n, text: row.text, state: row.state, by: row.by })) }, null, 2)
            : dryText(result, workflow));
          return EXIT.ok;
        }
        return finish(ctx, flags, result, workflow);
      }

      let runId = null;
      const report = async message => {
        if (message.type === 'start') {
          const reply = await call(ctx, 'POST', `/${id}/runs`, { steps_total: message.steps_total, from: message.from, vars: message.vars });
          runId = reply && reply.run && reply.run.id;
          return { run_id: runId };
        }
        if (!runId) return null; // an older T-Agent keeps no run record
        if (message.type === 'step') await call(ctx, 'PATCH', `/runs/${encodeURIComponent(runId)}`, { step: message.step });
        else await call(ctx, 'PATCH', `/runs/${encodeURIComponent(runId)}`, { outcome: message.outcome, steps_done: message.steps_done, ...(message.failed ? { failed: message.failed } : {}) });
        return null;
      };
      const width = String(total).length;
      const onStep = flags.json ? undefined : row => ctx.out(` ${String(row.n).padStart(width)}/${row.of} ${(row.state === 'done' ? 'done' : 'FAILED').padEnd(5)} ${oneLine(row.text, 160)}`);
      if (!flags.json) ctx.out(`Workflow ${quote(oneLine(workflow.name, 80))} · ${workflow.site || '-'}${options.tabId !== null ? ` · tab ${options.tabId}` : ''}`);
      const result = await runWorkflow({ ...options, keep: Boolean(flags.keep), report, onStep });
      return finish(ctx, flags, result, workflow);
    },
  };

  // Prints the end of a run (or of a dry run that could not start) and, for a failure, throws the cause as every tcli command does.
  function finish(ctx, flags, result, workflow) {
    const failed = result.failed;
    if (flags.json) {
      ctx.out(JSON.stringify({
        ...(result.dry_run ? { dry_run: true } : {}), run_id: result.run_id || null, outcome: result.outcome, tab_id: result.tab_id === undefined ? null : result.tab_id,
        steps: result.steps || [], failed: failed ? { n: failed.n, id: failed.id, code: failed.code, message: failed.message, hint: failed.hint } : null,
        page: result.page || null, remaining: result.remaining || [], duration_ms: result.duration_ms,
      }, null, 2));
    } else if (failed) {
      for (const line of failureLines(result, workflow)) ctx.out(line);
    } else {
      const done = (result.steps || []).length;
      ctx.out(`Done: ${stepWord(done)} in ${secondsText(result.duration_ms)} s${result.run_id ? ` (run ${result.run_id})` : ''}`);
    }
    if (!failed) return EXIT.ok;
    const prefixed = failed.n > 0 && !/^WORKFLOW_/.test(failed.code) && !/^Step \d+ of /.test(failed.message) ? `Step ${failed.n} of ${workflow.steps.length}: ${failed.message}` : failed.message;
    const hint = failed.hint || hintFor(failed.code) || undefined;
    const error = new CliError(`${prefixed} (${failed.code})`, Number.isInteger(failed.exit) ? failed.exit : EXIT.usage, { error: failed.code, message: prefixed, ...(hint ? { hint } : {}) });
    if (hint) error.hint = hint;
    throw error;
  }

  return { list, show, make, save, rm, run: runCommand, runs, schema: schemaCommand };
}

module.exports = { createWorkflowCommands };
