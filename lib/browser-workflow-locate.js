'use strict';
// Finding the element of a step in a page snapshot (package T1). STUBS until package T1 builds them.
// See "Finding an element and running" in docs/design/browser-workflows.md.
const isStableSelector = () => false;
// locate(target, elements, { kind, queried }) -> { ok: true, ref, by } | { ok: false, code, count, need_query }
const locate = () => ({ ok: false, code: 'WORKFLOW_TARGET_NOT_FOUND', count: 0, need_query: false });

module.exports = { isStableSelector, locate };
