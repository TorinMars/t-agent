// The risk classifier of a command ("Risky actions: the classifier" in docs/design/browser-permissions.md). Pure: no chrome, no DOM.
// A base stub of extension 1.2.0: package X3a builds it. Nothing is risky yet.
import { WORDS, SEARCH_WORDS, DOWNLOAD_EXTENSIONS } from './risk-words.js';

// The kinds, strongest first. A request that is not GET is 'request:<METHOD>' and ranks as 'request'.
export const KINDS = Object.freeze(['own_page', 'frame', 'secret', 'pay', 'delete', 'send', 'upload', 'request', 'script', 'dialog', 'download', 'submit']);
// Kinds no rule and no mode ever covers: they ask every time and have no "Always allow".
export const NEVER_ALWAYS = Object.freeze(['secret', 'own_page', 'frame']);
// Commands whose target is inspected in the page before they run.
export const INSPECTED = Object.freeze(['input.click', 'input.type', 'input.press', 'input.fill', 'input.check', 'input.select', 'input.upload', 'input.drag']);

// The word kind of a label: 'pay' | 'delete' | 'send' | 'download' | null. `link`: a plain link, where only the "also links" words count and only at the start.
export function wordKind(text, { link = false } = {}) { void text; void link; void WORDS; return null; }
// Whether a label is a search word.
export function searchWords(text) { void text; void SEARCH_WORDS; return false; }
// -> null (not risky), or { kind, can_always, action: { verb, name, n, http_method, why }, target: { tag, role, name, context, place, href, files, dir, request, script, dialog } }.
// seen: the answer of inspectTarget (risk-page.js) or null. ctx: { url, ownOrigins: string[], dialog: null | { open, known, type, message } }.
export function classify(method, p, seen, ctx) { void method; void p; void seen; void ctx; void DOWNLOAD_EXTENSIONS; return null; }
