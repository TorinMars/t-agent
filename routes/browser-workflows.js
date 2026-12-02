'use strict';
// Browser workflow routes (package R): the tcli relay (mounted into the relay router of routes/browser-ext.js), the page router
// (/api/browser-workflows) and the linked-engine router (/v1/browser/workflows). STUBS until package R builds them.
// See "Routes" in docs/design/browser-workflows.md.
const express = require('express');

// deps: { bridge, recordings, sendError } (the relay router's own helpers).
function mountWorkflowRelay(router, deps) {} // eslint-disable-line no-unused-vars

// deps: { bridge: () => bridge, recordings: () => recordings }.
function createBrowserWorkflowsRouter(deps) { return express.Router(); } // eslint-disable-line no-unused-vars

// deps: { requireEngineAuth }.
function createWorkflowEngineRouter(deps) { return express.Router(); } // eslint-disable-line no-unused-vars

module.exports = { mountWorkflowRelay, createBrowserWorkflowsRouter, createWorkflowEngineRouter };
