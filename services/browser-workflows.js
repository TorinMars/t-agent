'use strict';
// Browser workflows: a web recording turned into steps a session runs again. The store (system_state rows), the run records and the settings-sync
// adapters live here (package S). STUB until package S builds it: the methods below have their final names and answer empty values.
// See "Storage and sync" in docs/design/browser-workflows.md.
const { WorkflowError } = require('../lib/browser-workflow-schema');

const CAPABILITY = 'browser:workflows';

function createBrowserWorkflows(deps = {}) { // eslint-disable-line no-unused-vars
  const notFound = () => { throw new WorkflowError('WORKFLOW_NOT_FOUND'); };
  return {
    list: () => [],
    get: notFound,
    save: () => { throw new Error('not built'); },
    patch: notFound,
    remove: notFound,
    runs: notFound,
    startRun: notFound,
    updateRun: () => { throw new WorkflowError('WORKFLOW_RUN_NOT_FOUND'); },
    exportForSync: () => null,
    importFromSync: () => false,
    runPrompt: () => '',
    summaryOf: () => null,
  };
}

let shared = null;
function getBrowserWorkflows() {
  if (!shared) shared = createBrowserWorkflows();
  return shared;
}

const byDb = new WeakMap();
function workflowsFor(db) {
  if (!db) return getBrowserWorkflows();
  let service = byDb.get(db);
  if (!service) { service = createBrowserWorkflows({ db }); byDb.set(db, service); }
  return service;
}

// The settings-sync registry adapters (group "browser-workflows"): `module().exportForSync(deps, owner)` and `importFromSync(deps, owner, value)`.
const exportForSync = () => null;
const importFromSync = () => false;
const runPrompt = () => '';

module.exports = { CAPABILITY, createBrowserWorkflows, getBrowserWorkflows, workflowsFor, exportForSync, importFromSync, runPrompt };
