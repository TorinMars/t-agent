// The page side of the risk classifier ("Risky actions: the classifier" in docs/design/browser-permissions.md).
// `inspectTarget(method, p)` is serialised by chrome.scripting.executeScript into the page's isolated world, so it must stay self-contained
// (no imports, no outer names). A base stub of extension 1.2.0: package X3a builds it.
// -> { found: false } | { found: true, ref, tag, role, type, name, text, value, title, href, download_attr, link_plain, is_submit, button_like,
//      editable, secret, is_file_input, frame, form, context, place, rect, fp }; for input.fill { found: true, fields, secret }.
// It installs globalThis.__tagentRisk = { check(guard, target) } for the guard of pageAction (page.js).
export function inspectTarget(method, p) { void method; void p; return { found: false }; }
