// The risk classifier ("Risky actions: the classifier" in docs/design/browser-permissions.md): the word lists, the pure classification of a
// command, and the page inspector with its fingerprint guard in real Chromium.
// The fixture pages are served by a tiny local HTTP server; the inspector is run from its own source text, so a reference to an outer name
// would fail here.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const TARGET_KEYS = ['tag', 'role', 'name', 'context', 'place', 'href', 'files', 'dir', 'request', 'script', 'dialog'];

// Part 1: the word lists (wordKind, searchWords).

test('labels: every list matches, and navigation labels stay safe', async () => {
  const { wordKind, searchWords } = await import('../risk.js');
  const cases = [
    // pay: a word, a phrase, a Chinese word
    ['Pay now', 'pay'],
    ['buy', 'pay'],
    ['Purchase', 'pay'],
    ['Checkout', 'pay'],
    ['Check out', 'pay'],
    ['Donate', 'pay'],
    ['Subscribe', 'pay'],
    ['Transfer money', 'pay'],
    ['Withdraw', 'pay'],
    ['Confirm', 'pay'],
    ['Top up', 'pay'],
    ['Add funds', 'pay'],
    ['Send money', 'pay'],
    ['Order now', 'pay'],
    ['Submit order', 'pay'],
    ['Place your order', 'pay'],
    ['Complete the purchase', 'pay'],
    ['\u652f\u4ed8', 'pay'],
    ['Please \u8d2d\u4e70 this', 'pay'],
    // delete
    ['Delete', 'delete'],
    ['Remove from list', 'delete'],
    ['Discard', 'delete'],
    ['Erase', 'delete'],
    ['Destroy', 'delete'],
    ['Revoke', 'delete'],
    ['Unsubscribe', 'delete'],
    ['Deactivate', 'delete'],
    ['Clear all', 'delete'],
    ['Cancel my order', 'delete'],
    ['Cancel this subscription', 'delete'],
    ['Empty the trash', 'delete'],
    ['Close my account', 'delete'],
    ['\u5220\u9664', 'delete'],
    // send
    ['Send', 'send'],
    ['Submit', 'send'],
    ['Post', 'send'],
    ['Publish', 'send'],
    ['Reply', 'send'],
    ['Share', 'send'],
    ['Invite', 'send'],
    ['Forward', 'send'],
    ['\u53d1\u9001', 'send'],
    // download
    ['Download', 'download'],
    ['Save as', 'download'],
    ['\u4e0b\u8f7d', 'download'],
    // negatives of the word lists
    ['Export report', null],
    ['Filters', null],
    ['Save draft', null],
    ['Search', null],
    ['Cookie settings', null],
    ['Order history', null],
    ['Sender list', null],
    ['Confirm', 'pay'],
    // case and width are normalised
    ['DELETE', 'delete'],
    ['\uFF24\uFF45\uFF4C\uFF45\uFF54\uFF45', 'delete'],
    ['CONFIRM AND SEND', 'pay'],
  ];
  for (const [label, expected] of cases) assert.equal(wordKind(label), expected, JSON.stringify(label));
  // Plain links: only the "also links" words, only at the start
  assert.equal(wordKind('Buy now', { link: true }), 'pay');
  assert.equal(wordKind('How to pay', { link: true }), null);
  assert.equal(wordKind('Order history', { link: true }), null);
  assert.equal(wordKind('Posts', { link: true }), null);
  assert.equal(wordKind('Post', { link: true }), null);
  assert.equal(wordKind('Send message', { link: true }), 'send');
  assert.equal(wordKind('Delete account', { link: true }), 'delete');
  assert.equal(wordKind('Download report', { link: true }), 'download');
  assert.equal(wordKind('Complete your purchase', { link: true }), null);
  // Two kinds: the strongest wins
  assert.equal(wordKind('Confirm and send', { link: false }), 'pay');
  assert.equal(wordKind('Delete and send'), 'delete');
  assert.equal(wordKind('Download and send'), 'send');
  assert.equal(wordKind(''), null);
  assert.equal(wordKind(null), null);
  // Search words
  for (const word of ['Search', 'Find', 'Filter', 'Query', 'Lookup']) assert.equal(searchWords(word), true, word);
  assert.equal(searchWords('\u641c\u7d22'), true);
  assert.equal(searchWords('\u67e5\u627e this'), true);
  assert.equal(searchWords('Searching'), false);
  assert.equal(searchWords('Researcher'), false);
  assert.equal(searchWords('Delete'), false);
  assert.equal(searchWords(''), false);
  assert.equal(searchWords(null), false);
});

// Part 2: classify, with hand-made descriptions of what the page inspector returns.

const formOf = (over = {}) => ({ name: null, method: 'post', action: 'https://acme.example/invoices', has_password: false, has_file: false, structural_search: false, ...over });
const seenOf = (over = {}) => ({
  found: true, ref: 'e7', tag: 'button', role: 'button', type: 'submit', name: 'Send invoice', text: 'Send invoice', value: null, title: null,
  href: null, download_attr: false, link_plain: false, is_submit: true, button_like: true, editable: false, secret: false, is_file_input: false,
  frame: null, form: null, field_search: false, search_text: '', context: 'In the form \u201cNew invoice\u201d', place: 'middle centre',
  rect: { x: 10, y: 10, w: 100, h: 30 }, fp: 'fx', ...over,
});
// The buttons and fields of the tests below have no other text than the one named.
const fieldOf = (over = {}) => seenOf({ tag: 'input', role: 'textbox', type: 'text', name: 'Amount', text: null, value: null, is_submit: false, button_like: false, ...over });
const buttonOf = (name, over = {}) => seenOf({ name, text: null, is_submit: false, ...over });
const CTX = { url: 'https://acme.example/invoices/new', ownOrigins: [], dialog: null };
const OWN_CTX = { url: 'http://127.0.0.1:3000/tasks', ownOrigins: ['http://127.0.0.1:3000', 'https://t01.example.net'], dialog: null };
const shape = result => assert.deepEqual(Object.keys(result.target).sort(), [...TARGET_KEYS].sort(), JSON.stringify(Object.keys(result.target)));

test('classify: T-Agent own page, scripts and requests', async () => {
  const { classify } = await import('../risk.js');
  // own_page wins, also over a script, and has no "Always allow"
  const own = classify('input.click', {}, seenOf(), OWN_CTX);
  assert.equal(own.kind, 'own_page');
  assert.equal(own.can_always, false);
  assert.equal(own.action.why, 'own_page');
  assert.equal(own.action.verb, 'click');
  assert.equal(own.target.name, 'Send invoice');
  shape(own);
  const ownScript = classify('page.eval', { expression: 'fetch("/api/x")' }, null, OWN_CTX);
  assert.equal(ownScript.kind, 'own_page');
  assert.equal(ownScript.target.script.text, 'fetch("/api/x")');
  const ownRequest = classify('page.fetch', { method: 'POST', url: '/x', body: 'ab' }, null, OWN_CTX);
  assert.equal(ownRequest.kind, 'own_page');
  assert.equal(ownRequest.action.http_method, 'POST');
  assert.equal(ownRequest.target.request.body_bytes, 2);
  const ownUpload = classify('input.upload', { files: ['/tmp/a.pdf'] }, null, OWN_CTX);
  assert.equal(ownUpload.kind, 'own_page');
  assert.equal(ownUpload.action.n, 1);
  assert.equal(ownUpload.target.files[0].name, 'a.pdf');
  // Not own_page: leaving the page, pointing at it, reads
  for (const method of ['tabs.close', 'tabs.navigate', 'tabs.activate', 'tabs.open', 'input.hover', 'input.scroll']) assert.equal(classify(method, {}, seenOf(), OWN_CTX), null, method);
  for (const method of ['page.snapshot', 'page.query', 'page.wait', 'page.screenshot', 'page.console', 'net.start', 'record.start', 'debug.detach', 'downloads.list']) assert.equal(classify(method, {}, seenOf(), OWN_CTX), null, method);
  assert.equal(classify('page.dialog', {}, seenOf(), OWN_CTX), null);
  assert.equal(classify('page.dialog', { action: 'status' }, seenOf(), OWN_CTX), null);
  assert.equal(classify('page.dialog', { action: 'accept' }, null, { ...OWN_CTX, dialog: { open: true, known: true, type: 'confirm', message: 'x' } }).kind, 'own_page');
  // The same click on another origin is classified normally
  const send = classify('input.click', {}, seenOf(), CTX);
  assert.equal(send.kind, 'send');
  assert.equal(send.can_always, true);
  assert.equal(send.action.why, 'text');
  assert.equal(send.action.verb, 'click');
  assert.equal(send.target.tag, 'button');
  assert.equal(send.target.role, 'button');
  assert.equal(send.target.context, 'In the form \u201cNew invoice\u201d');
  assert.equal(send.target.place, 'middle centre');
  shape(send);

  // page.eval: always a script, its text cut to 600 with the full length kept
  const expression = 'x'.repeat(700);
  const script = classify('page.eval', { expression }, null, CTX);
  assert.equal(script.kind, 'script');
  assert.equal(script.can_always, true);
  assert.equal(script.action.verb, 'script');
  assert.equal(script.action.why, 'script');
  assert.equal(script.action.name, null);
  assert.equal(script.target.script.text.length, 600);
  assert.equal(script.target.script.length, 700);
  shape(script);

  // page.fetch: GET, HEAD, OPTIONS and an invalid method; then the details
  for (const method of [undefined, 'get', 'HEAD', 'options']) assert.equal(classify('page.fetch', { url: '/x', method }, null, CTX), null, String(method));
  const post = classify('page.fetch', { method: 'post', url: '/api/items', body: '{"a":1}', headers: { 'Content-Type': 'application/json' }, credentials: 'include' }, null, CTX);
  assert.equal(post.kind, 'request:POST');
  assert.equal(post.can_always, true);
  assert.equal(post.action.verb, 'request');
  assert.equal(post.action.http_method, 'POST');
  assert.equal(post.action.why, 'method');
  assert.deepEqual(post.target.request, { method: 'POST', url: 'https://acme.example/api/items', body_bytes: 7, content_type: 'application/json', with_credentials: true });
  shape(post);
  const del = classify('page.fetch', { method: 'DELETE', url: 'https://elsewhere.example/items/1', credentials: 'omit' }, null, CTX);
  assert.equal(del.kind, 'request:DELETE');
  assert.equal(del.target.request.url, 'https://elsewhere.example/items/1');
  assert.equal(del.target.request.with_credentials, false);
  assert.equal(del.target.request.content_type, null);
  assert.equal(del.target.request.body_bytes, 0);
  // UTF-8 byte length, a lower-case header name, the cut address
  const text = classify('page.fetch', { method: 'put', url: '/x', body: '\u00e9', headers: { 'content-type': 'text/plain' } }, null, CTX);
  assert.equal(text.kind, 'request:PUT');
  assert.equal(text.target.request.body_bytes, 2);
  assert.equal(text.target.request.content_type, 'text/plain');
  const long = classify('page.fetch', { method: 'PATCH', url: `/${'a'.repeat(2500)}` }, null, CTX);
  assert.equal(long.target.request.url.length, 2000);
  // A method that is not 1 to 10 letters
  const invalid = classify('page.fetch', { method: 'PO ST' }, null, CTX);
  assert.equal(invalid.kind, 'request:OTHER');
  shape(invalid);

  // input.upload: paths without files_info, then with it
  const paths = classify('input.upload', { files: ['/tmp/report.pdf', 'C:\\docs\\note.txt'] }, null, CTX);
  assert.equal(paths.kind, 'upload');
  assert.equal(paths.can_always, true);
  assert.equal(paths.action.verb, 'upload');
  assert.equal(paths.action.n, 2);
  assert.equal(paths.action.why, 'files');
  assert.deepEqual(paths.target.files, [{ name: 'report.pdf', bytes: null }, { name: 'note.txt', bytes: null }]);
  assert.equal(paths.target.dir, null);
  shape(paths);
  const info = classify('input.upload', { files: ['/tmp/a.pdf', '/tmp/b.pdf'], files_info: { dir: '/tmp', files: [{ name: 'a.pdf', bytes: 214032 }, { name: 'b.pdf', bytes: 12 }] } }, null, CTX);
  assert.equal(info.action.n, 2);
  assert.deepEqual(info.target.files, [{ name: 'a.pdf', bytes: 214032 }, { name: 'b.pdf', bytes: 12 }]);
  assert.equal(info.target.dir, '/tmp');

  // page.dialog: alert is safe, anything else asks
  const confirm = classify('page.dialog', { action: 'accept' }, null, { ...CTX, dialog: { open: true, known: true, type: 'confirm', message: 'Delete everything?' } });
  assert.equal(confirm.kind, 'dialog');
  assert.equal(confirm.action.verb, 'dialog');
  assert.equal(confirm.action.why, 'dialog');
  assert.deepEqual(confirm.target.dialog, { type: 'confirm', message: 'Delete everything?' });
  shape(confirm);
  assert.equal(classify('page.dialog', { action: 'accept' }, null, { ...CTX, dialog: { open: true, known: true, type: 'alert', message: 'Saved' } }), null);
  const unknown = classify('page.dialog', { action: 'accept' }, null, { ...CTX, dialog: { open: true, known: false } });
  assert.equal(unknown.kind, 'dialog');
  assert.deepEqual(unknown.target.dialog, { type: 'unknown', message: '' });
  assert.equal(classify('page.dialog', { action: 'accept' }, null, { ...CTX, dialog: { open: false, known: true, type: 'confirm' } }), null);
  assert.equal(classify('page.dialog', { action: 'accept' }, null, CTX), null);
  assert.equal(classify('page.dialog', { action: 'dismiss' }, null, { ...CTX, dialog: { open: true, known: true, type: 'confirm' } }), null);
});

test('classify: secret fields, checks, drags, keys and clicks', async () => {
  const { classify } = await import('../risk.js');
  // Without a found target nothing below is judged
  assert.equal(classify('input.click', {}, null, CTX), null);
  assert.equal(classify('input.click', {}, { found: false }, CTX), null);
  assert.equal(classify('input.fill', {}, { found: false, secret: true }, CTX), null);

  // input.fill: secret when any field is; the count is the number of fields
  const fill = classify('input.fill', {}, { found: true, fields: 3, secret: true }, CTX);
  assert.equal(fill.kind, 'secret');
  assert.equal(fill.can_always, false);
  assert.equal(fill.action.verb, 'fill');
  assert.equal(fill.action.n, 3);
  assert.equal(fill.action.why, 'secret');
  assert.equal(classify('input.fill', {}, { found: true, fields: 2, secret: false }, CTX), null);

  // input.type: secret, else submit: true is Enter
  assert.equal(classify('input.type', {}, seenOf({ tag: 'input', role: 'textbox', secret: true }), CTX).kind, 'secret');
  assert.equal(classify('input.type', {}, seenOf({ tag: 'input', role: 'textbox', secret: false }), CTX), null);
  const typed = classify('input.type', { submit: true }, fieldOf({ form: formOf() }), CTX);
  assert.equal(typed.kind, 'submit');
  assert.equal(typed.action.verb, 'type');
  assert.equal(typed.action.why, 'form');

  // type --keys: a line break in the text is Enter key by key, judged as Enter in that field (a message box sends)
  const box = () => seenOf({ tag: 'textarea', role: 'textbox', name: 'Message', text: null, is_submit: false, button_like: false });
  assert.equal(classify('input.type', { keys: true, text: 'one\ntwo' }, box(), CTX).kind, 'send');
  assert.equal(classify('input.type', { keys: true, text: 'one\r\ntwo' }, box(), CTX).action.why, 'enter');
  assert.equal(classify('input.type', { keys: true, text: 'one line' }, box(), CTX), null);
  assert.equal(classify('input.type', { text: 'one\ntwo' }, box(), CTX), null, 'the whole text inserted at once is not an Enter');
  assert.equal(classify('input.type', { keys: true, focused: true, text: 'x' }, seenOf({ tag: 'input', role: 'textbox', secret: true }), CTX).kind, 'secret');
  // input.paste: written like typing (the verb is type), secret in a secret field, nothing else asks
  const pasteSecret = classify('input.paste', { text: 'x' }, seenOf({ tag: 'input', role: 'textbox', secret: true }), CTX);
  assert.equal(pasteSecret.kind, 'secret');
  assert.equal(pasteSecret.can_always, false);
  assert.equal(pasteSecret.action.verb, 'type');
  assert.equal(classify('input.paste', { text: 'x' }, seenOf({ tag: 'input', role: 'textbox', secret: false }), CTX), null);
  assert.equal(classify('input.paste', { html: '<b>x</b>' }, box(), CTX), null);
  assert.equal(classify('input.paste', { text: 'x' }, null, CTX), null);
  assert.equal(classify('input.paste', { text: 'x' }, { found: false }, CTX), null);
  assert.equal(classify('input.paste', { text: 'x' }, seenOf({ tag: 'body', editable: true }), { ...CTX, url: 'http://127.0.0.1:3000/', ownOrigins: ['http://127.0.0.1:3000'] }).kind, 'own_page');
  const { INSPECTED } = await import('../risk.js');
  assert.equal(INSPECTED.includes('input.paste'), true);

  // input.select and input.check
  assert.equal(classify('input.select', {}, seenOf({ tag: 'select', role: 'combobox', secret: true }), CTX).kind, 'secret');
  assert.equal(classify('input.select', {}, seenOf({ tag: 'select', role: 'combobox', secret: false }), CTX), null);
  const checkbox = classify('input.check', {}, buttonOf('Delete after 30 days'), CTX);
  assert.equal(checkbox.kind, 'delete');
  assert.equal(checkbox.action.verb, 'check');
  assert.equal(checkbox.action.why, 'text');
  assert.equal(classify('input.check', {}, buttonOf('Pay now'), CTX).kind, 'pay');
  assert.equal(classify('input.check', {}, buttonOf('Send reminder'), CTX).kind, 'send');
  assert.equal(classify('input.check', {}, buttonOf('Save draft'), CTX), null);
  assert.equal(classify('input.check', {}, buttonOf('Download'), CTX), null);

  // input.drag: only Delete is risky
  assert.equal(classify('input.drag', {}, buttonOf('Trash'), CTX), null);
  const drag = classify('input.drag', {}, buttonOf('Delete'), CTX);
  assert.equal(drag.kind, 'delete');
  assert.equal(drag.action.verb, 'drag');
  assert.equal(drag.action.why, 'text');

  // Enter on a button is a click; a plain Cancel button stays safe
  const enterSend = classify('input.press', { key: 'Enter' }, buttonOf('Send invoice', { is_submit: true }), CTX);
  assert.equal(enterSend.kind, 'send');
  assert.equal(enterSend.action.verb, 'press');
  assert.equal(classify('input.press', { key: 'Enter' }, buttonOf('Cancel', { tag: 'button', role: 'button' }), CTX), null);
  // Enter in a message box sends; in a search-like message box it is safe
  assert.equal(classify('input.press', { key: 'Enter' }, seenOf({ tag: 'textarea', role: 'textbox', name: 'Message', text: null, is_submit: false, button_like: false }), CTX).kind, 'send');
  assert.equal(classify('input.press', { key: 'Enter' }, seenOf({ tag: 'textarea', role: 'textbox', name: 'Message', text: null, is_submit: false, button_like: false }), CTX).action.why, 'enter');
  const searchBox = seenOf({ tag: 'textarea', role: 'textbox', name: 'Search', text: null, is_submit: false, button_like: false, form: formOf({ structural_search: true }) });
  assert.equal(classify('input.press', { key: 'Enter' }, searchBox, CTX), null);
  assert.equal(classify('input.press', { key: 'Enter' }, seenOf({ tag: 'div', role: '', editable: true, name: 'Compose', text: null, is_submit: false, button_like: false }), CTX).kind, 'send');
  // Enter in a form field submits; search-like fields do not
  const entered = classify('input.press', { key: 'Enter' }, fieldOf({ form: formOf() }), CTX);
  assert.equal(entered.kind, 'submit');
  assert.equal(entered.action.why, 'form');
  assert.equal(classify('input.press', { key: 'Enter' }, fieldOf({ form: formOf({ structural_search: true }) }), CTX), null);
  assert.equal(classify('input.press', { key: 'Enter' }, fieldOf({ field_search: true }), CTX), null);
  assert.equal(classify('input.press', { key: 'Enter' }, fieldOf({ form: null, search_text: 'search this site' }), CTX), null);
  // A lone text input submits too
  assert.equal(classify('input.press', { key: 'Enter' }, fieldOf({ name: 'Note', form: null }), CTX).kind, 'submit');
  // Modifiers do not change Enter
  assert.equal(classify('input.press', { key: 'Enter', modifiers: ['Meta'] }, buttonOf('Send invoice'), CTX).kind, 'send');

  // Space on a button is a click; a typing key in a secret field is secret
  assert.equal(classify('input.press', { key: ' ' }, buttonOf('Send invoice'), CTX).kind, 'send');
  assert.equal(classify('input.press', { key: ' ' }, fieldOf({ secret: true }), CTX).kind, 'secret');
  assert.equal(classify('input.press', { key: 'a' }, fieldOf({ secret: true }), CTX).kind, 'secret');
  assert.equal(classify('input.press', { key: 'Backspace' }, fieldOf({ secret: true }), CTX).kind, 'secret');
  assert.equal(classify('input.press', { key: 'Delete' }, fieldOf({ secret: true }), CTX).kind, 'secret');
  assert.equal(classify('input.press', { key: 'a' }, fieldOf({ secret: false }), CTX), null);
  assert.equal(classify('input.press', { key: 'ArrowDown' }, buttonOf('Send invoice', { secret: true }), CTX), null);
  assert.equal(classify('input.press', { key: 'Tab' }, fieldOf({ secret: true }), CTX), null);

  // input.click: frames, text (also links), downloads and submits; the strongest kind wins
  const frame = classify('input.click', {}, seenOf({ frame: { src: 'https://other.example/embed' } }), CTX);
  assert.equal(frame.kind, 'frame');
  assert.equal(frame.can_always, false);
  assert.equal(frame.action.why, 'frame');
  assert.equal(classify('input.click', {}, buttonOf('Order history', { tag: 'a', role: 'link', link_plain: true, is_submit: false }), CTX), null);
  assert.equal(classify('input.click', {}, buttonOf('How to pay', { tag: 'a', role: 'link', link_plain: true, is_submit: false }), CTX), null);
  assert.equal(classify('input.click', {}, buttonOf('Posts', { tag: 'a', role: 'link', link_plain: true, is_submit: false }), CTX), null);
  assert.equal(classify('input.click', {}, buttonOf('Buy now', { tag: 'a', role: 'link', link_plain: true, is_submit: false }), CTX).kind, 'pay');
  const pdf = classify('input.click', {}, buttonOf('Quarterly report', { tag: 'a', role: 'link', link_plain: true, href: 'https://acme.example/files/REPORT.PDF', is_submit: false }), CTX);
  assert.equal(pdf.kind, 'download');
  assert.equal(pdf.action.why, 'download');
  const pdfNamed = classify('input.click', {}, buttonOf('Download report.pdf', { tag: 'a', role: 'link', link_plain: true, href: 'https://acme.example/files/report.pdf', is_submit: false }), CTX);
  assert.equal(pdfNamed.kind, 'download');
  const downloadAttr = classify('input.click', {}, buttonOf('Export data', { tag: 'a', role: 'link', link_plain: true, href: 'https://acme.example/files/export.bin', download_attr: true, is_submit: false }), CTX);
  assert.equal(downloadAttr.kind, 'download');
  const submit = classify('input.click', {}, buttonOf('Export report', { is_submit: true, form: formOf() }), CTX);
  assert.equal(submit.kind, 'submit');
  assert.equal(submit.action.why, 'form');
  assert.equal(classify('input.click', {}, buttonOf('Go', { is_submit: true, form: formOf({ structural_search: true }) }), CTX), null);
  assert.equal(classify('input.click', {}, buttonOf('Go', { is_submit: true, field_search: true, form: formOf() }), CTX), null);
  // Strongest kind: pay, then delete, then send, then download, then submit
  assert.equal(classify('input.click', {}, seenOf({ name: 'Confirm and send', text: null, is_submit: true, form: formOf() }), CTX).kind, 'pay');
  assert.equal(classify('input.click', {}, seenOf({ name: 'Delete and send', text: null }), CTX).kind, 'delete');
  assert.equal(classify('input.click', {}, seenOf({ name: 'Download and send', text: null, is_submit: false }), CTX).kind, 'send');
  assert.equal(classify('input.click', {}, seenOf({ name: 'Checkout', text: null, is_submit: true, form: formOf() }), CTX).kind, 'pay');
  // The name is cut to 80 in the action, the full name stays in the target
  const longName = `Send ${'X'.repeat(95)}`;
  const long = classify('input.click', {}, seenOf({ name: longName, text: null, is_submit: false }), CTX);
  assert.equal(long.action.name.length, 80);
  assert.equal(long.target.name.length, 100);
  shape(long);
  // Every result has the eleven target keys
  for (const result of [frame, pdf, submit, fill, typed, checkbox, drag, enterSend, entered]) shape(result);
  for (const result of [classify('page.eval', { expression: '1' }, null, CTX), classify('page.fetch', { method: 'POST', url: '/x' }, null, CTX), classify('input.upload', { files: ['/a/b.pdf'] }, null, CTX), classify('page.dialog', { action: 'accept' }, null, { ...CTX, dialog: { open: true, known: false } }), classify('input.click', {}, seenOf(), OWN_CTX)]) shape(result);
});

// Part 3: the page inspector and its guard in real Chromium.

test('inspectTarget and __tagentRisk.check in Chromium', { timeout: 180000 }, async t => {
  let chromium;
  try {
    ({ chromium } = require('playwright'));
  } catch {
    t.skip('playwright is not installed');
    return;
  }
  const PAGES = path.join(__dirname, 'pages');
  const TYPES = { '.html': 'text/html' };
  const server = http.createServer((req, res) => {
    const name = decodeURIComponent(new URL(req.url, 'http://x').pathname).slice(1);
    if (!/^[a-z0-9.-]+$/.test(name) || !fs.existsSync(path.join(PAGES, name))) {
      res.statusCode = 404;
      res.end('not found');
      return;
    }
    res.setHeader('Content-Type', TYPES[path.extname(name)] || 'application/octet-stream');
    res.end(fs.readFileSync(path.join(PAGES, name)));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const port = server.address().port;
  let browser;
  try {
    browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  } catch (error) {
    t.skip(`no Chromium to run (set CHROME_PATH): ${String(error.message).split('\n')[0]}`);
    return;
  }
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1000, height: 800 } });
  t.after(() => page.close());
  await page.goto(`http://127.0.0.1:${port}/risk.html`);
  const { inspectTarget } = await import('../risk-page.js');
  // Run the inspector from its source text: it must not use any outer name.
  const source = inspectTarget.toString();
  const inspect = (method, p) => page.evaluate(([src, m, q]) => (0, eval)('(' + src + ')')(m, q), [source, method, p]);
  const check = (guard, target) => page.evaluate(([g, target]) => globalThis.__tagentRisk.check(g, target), [guard, target]);
  const refIs = (ref, selector) => page.evaluate(([r, s]) => globalThis.__tagentPage.refs.get(r) === document.querySelector(s), [ref, selector]);

  // The control lift: the span is judged as the button; the label as its input
  const send = await inspect('input.click', { target: { text: 'Send invoice' } });
  assert.equal(send.found, true);
  assert.equal(send.tag, 'button');
  assert.equal(send.name, 'Send invoice');
  assert.equal(send.is_submit, true);
  assert.equal(send.button_like, true);
  assert.equal(send.secret, false);
  assert.equal(send.form.name, 'New invoice');
  assert.equal(send.form.method, 'post');
  assert.equal(send.form.action, `http://127.0.0.1:${port}/invoices`);
  assert.equal(send.form.has_password, true);
  assert.equal(send.form.structural_search, false);
  assert.equal(send.context, 'In the form \u201cNew invoice\u201d');
  assert.match(send.place, /^(top|middle|bottom) (left|centre|right)$/);
  assert.equal(await refIs(send.ref, '#send-invoice span'), true);
  const attach = await inspect('input.click', { target: { selector: '#attach-label' } });
  assert.equal(attach.tag, 'input');
  assert.equal(attach.type, 'file');
  assert.equal(attach.is_file_input, true);
  assert.equal(attach.name, 'Attach files');
  const shadow = await inspect('input.click', { target: { selector: '#shadow-button' } });
  assert.equal(shadow.found, true);
  assert.equal(shadow.name, 'Shadow button');

  // Secret fields, the search form, the switch
  const password = await inspect('input.type', { target: { selector: '#password' } });
  assert.equal(password.secret, true);
  assert.equal(password.value, null);
  const code = await inspect('input.type', { target: { selector: '#one-time-code' } });
  assert.equal(code.secret, true);
  const search = await inspect('input.type', { target: { selector: '#search-field' } });
  assert.equal(search.field_search, true);
  assert.equal(search.form.structural_search, true);
  const message = await inspect('input.type', { target: { selector: '#message' } });
  assert.equal(message.secret, false);
  const switchTarget = await inspect('input.check', { target: { selector: '#switch' } });
  assert.equal(switchTarget.role, 'switch');
  assert.equal(switchTarget.name, 'Delete after 30 days');

  // A different frame: a point inside the cross-origin iframe is the iframe element
  const framePoint = await page.evaluate(() => {
    const rect = document.querySelector('#other-site').getBoundingClientRect();
    return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
  });
  const frame = await inspect('input.click', { target: framePoint });
  assert.equal(frame.found, true);
  assert.equal(frame.tag, 'iframe');
  assert.deepEqual(frame.frame, { src: `http://localhost:${port}/risk-frame.html` });

  // Links: plain, a file by its address, a download attribute
  const orders = await inspect('input.click', { target: { selector: '#orders' } });
  assert.equal(orders.link_plain, true);
  const report = await inspect('input.click', { target: { selector: '#report' } });
  assert.equal(report.link_plain, true);
  assert.equal(report.href, `http://127.0.0.1:${port}/files/report.pdf`);
  assert.equal(report.download_attr, false);
  const exported = await inspect('input.click', { target: { selector: '#export' } });
  assert.equal(exported.download_attr, true);

  // place: the corners of the viewport
  assert.equal((await inspect('input.click', { target: { selector: '#corner-top-left' } })).place, 'top left');
  assert.equal((await inspect('input.click', { target: { selector: '#corner-bottom-right' } })).place, 'bottom right');

  // The fingerprint: equal for two inspections of one control, different for another
  const again = await inspect('input.click', { target: { selector: '#send-invoice' } });
  assert.equal(again.fp, send.fp);
  const pay = await inspect('input.click', { target: { selector: '#pay-now' } });
  assert.notEqual(pay.fp, send.fp);

  // No scroll and no focus change
  await page.focus('#search-field');
  await page.evaluate(() => scrollTo(0, 120));
  const before = await page.evaluate(() => ({ y: scrollY, active: document.activeElement.id }));
  await inspect('input.click', { target: { selector: '#send-invoice' } });
  const after = await page.evaluate(() => ({ y: scrollY, active: document.activeElement.id }));
  assert.deepEqual(after, before);

  // input.press reads the focused element; input.fill counts the fields and finds the secret one
  const pressed = await inspect('input.press', {});
  assert.equal(pressed.found, true);
  assert.equal(pressed.tag, 'input');
  assert.equal(await refIs(pressed.ref, '#search-field'), true);
  assert.deepEqual(await inspect('input.fill', { fields: [{ target: { selector: '#search-field' }, value: 'x' }, { target: { selector: '#password' }, value: 'y' }] }), { found: true, fields: 2, secret: true });
  assert.deepEqual(await inspect('input.fill', { fields: [{ target: { selector: '#message' }, value: 'x' }] }), { found: true, fields: 1, secret: false });
  assert.deepEqual(await inspect('input.fill', { fields: 'nope' }), { found: false });

  // The guard: null right after an inspection
  await page.evaluate(() => scrollTo(0, 0));
  const first = await inspect('input.click', { target: { selector: '#send-invoice' } });
  assert.equal(await check({ ref: first.ref, fp: first.fp, asked: true }, {}), null);
  assert.equal(await check({ ref: first.ref, fp: first.fp, asked: false }, {}), null);

  // A replaced node: TARGET_CHANGED when a question was asked, REF_NOT_FOUND otherwise
  await page.evaluate(() => {
    const old = document.querySelector('#send-invoice');
    old.replaceWith(old.cloneNode(true));
  });
  assert.match(await check({ ref: first.ref, fp: first.fp, asked: true }, {}), /^TARGET_CHANGED: /);
  assert.match(await check({ ref: first.ref, fp: first.fp, asked: false }, {}), /^REF_NOT_FOUND: /);

  // Changed text
  const textTarget = await inspect('input.click', { target: { selector: '#send-invoice' } });
  await page.evaluate(() => {
    document.querySelector('#send-invoice span').textContent = 'Send invoice now';
  });
  assert.match(await check({ ref: textTarget.ref, fp: textTarget.fp, asked: true }, {}), /^TARGET_CHANGED: /);
  assert.match(await check({ ref: textTarget.ref, fp: textTarget.fp, asked: false }, {}), /^REF_NOT_FOUND: /);

  // A changed form action
  const actionTarget = await inspect('input.click', { target: { selector: '#send-invoice' } });
  await page.evaluate(() => document.querySelector('#invoice-form').setAttribute('action', '/other'));
  assert.match(await check({ ref: actionTarget.ref, fp: actionTarget.fp, asked: true }, {}), /^TARGET_CHANGED: /);
  assert.match(await check({ ref: actionTarget.ref, fp: actionTarget.fp, asked: false }, {}), /^REF_NOT_FOUND: /);

  // type --focused and a paste without a target are judged on the element that has the focus, a press too
  await page.focus('#password');
  assert.equal((await inspect('input.type', { focused: true, text: 'x' })).secret, true);
  assert.equal((await inspect('input.paste', { text: 'x' })).secret, true);
  assert.equal((await inspect('input.paste', { text: 'x', target: { selector: '#message' } })).secret, false, 'a target is judged by itself');
  await page.focus('#message');
  const onFocus = await inspect('input.type', { focused: true, text: 'x' });
  assert.deepEqual([onFocus.tag, onFocus.secret, onFocus.name], ['textarea', false, 'Message']);
  assert.equal((await inspect('input.type', { text: 'x', target: { selector: '#password' } })).secret, true, 'without focused the target counts');

  // An editor with no name of its own is named by its text: typing must not change its fingerprint (type --keys --submit checks it again)
  await page.evaluate(() => {
    const editor = document.createElement('div');
    editor.id = 'editor';
    editor.contentEditable = 'true';
    editor.textContent = 'Draft';
    document.body.appendChild(editor);
    editor.focus();
  });
  const editor = await inspect('input.type', { focused: true, text: 'x' });
  assert.equal(editor.editable, true);
  assert.equal(editor.name, 'Draft');
  await page.evaluate(() => { document.getElementById('editor').textContent = 'Draft with much more text typed into it'; });
  assert.equal(await check({ ref: editor.ref, fp: editor.fp, focus: true, asked: true }, {}), null, 'the same editor after typing');
  await page.evaluate(() => document.getElementById('editor').remove());

  // focus: true after the focus moved
  const focusedTarget = await inspect('input.type', { target: { selector: '#message' } });
  await page.focus('#search-field');
  assert.match(await check({ ref: focusedTarget.ref, fp: focusedTarget.fp, focus: true, asked: true }, {}), /^TARGET_CHANGED: /);

  // point: a covering element refuses, a point inside the node passes
  const covered = await inspect('input.click', { target: { selector: '#covered' } });
  const coveredPoint = { x: covered.rect.x + covered.rect.w / 2, y: covered.rect.y + covered.rect.h / 2 };
  assert.equal(await check({ ref: covered.ref, fp: covered.fp, point: coveredPoint, asked: true }, {}), 'ELEMENT_NOT_INTERACTABLE: Another element covers the target');
  const button = await inspect('input.click', { target: { selector: '#send-invoice' } });
  const inside = { x: button.rect.x + button.rect.w / 2, y: button.rect.y + button.rect.h / 2 };
  assert.equal(await check({ ref: button.ref, fp: button.fp, point: inside, asked: true }, {}), null);

  // An x,y target that now hits another element has changed
  const atPoint = await inspect('input.click', { target: inside });
  await page.evaluate(({ x, y }) => {
    const cover = document.createElement('div');
    cover.style.cssText = `position:fixed;left:${x - 2}px;top:${y - 2}px;width:10px;height:10px;z-index:2147483647;background:#000`;
    document.body.appendChild(cover);
  }, inside);
  assert.match(await check({ ref: atPoint.ref, fp: atPoint.fp, asked: true }, { x: inside.x, y: inside.y }), /^TARGET_CHANGED: /);
});
