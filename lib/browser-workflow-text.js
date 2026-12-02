'use strict';
// The sentences of a workflow (package C): `stepText(step)` for the person and the page, `targetText(target)` for the CLI, `slug(text)` for input
// names. STUBS until package C builds them. See "Making one from a recording" in docs/design/browser-workflows.md.
const stepText = step => (step && step.do) || '';
const targetText = () => '';
const slug = () => 'input';

module.exports = { stepText, targetText, slug };
