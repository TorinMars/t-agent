// The pure parts of the mail reader: the presets and the checks of an account (lib/mail-presets.js), the message ids (lib/mail-ids.js), the cleaning of a
// message's HTML and the document of its frame (lib/mail-html.js), and the reading of IMAP data (lib/mail-parse.js). No network, no server.
const test = require('node:test');
const assert = require('node:assert/strict');
const presets = require('../lib/mail-presets');
const ids = require('../lib/mail-ids');
const mailHtml = require('../lib/mail-html');
const parse = require('../lib/mail-parse');

test('the presets name the IMAP server of each provider and where to get the code', () => {
  const byId = Object.fromEntries(presets.PRESETS.map(preset => [preset.id, preset]));
  assert.deepEqual(presets.PRESETS.map(preset => preset.id), ['qq', '163', '126', 'gmail', 'icloud', 'exmail', 'aliyun', 'custom']);
  assert.equal(byId.qq.host, 'imap.qq.com');
  assert.equal(byId['163'].host, 'imap.163.com');
  assert.equal(byId['163'].idCommand, true, '163 needs the IMAP ID command');
  assert.equal(byId['126'].idCommand, true);
  assert.equal(byId.gmail.host, 'imap.gmail.com');
  assert.equal(byId.gmail.archive, 'all');
  assert.equal(byId.icloud.host, 'imap.mail.me.com');
  assert.equal(byId.exmail.host, 'imap.exmail.qq.com');
  assert.match(byId.aliyun.host, /aliyun\.com$/);
  for (const preset of presets.PRESETS) { assert.ok(preset.hint.length > 20, `${preset.id} has a hint`); assert.equal(preset.port, 993); assert.equal(preset.security, 'ssl'); }
  assert.match(byId.qq.hint, /authorization code/);
  assert.match(byId.gmail.hint, /app password/);
  assert.match(byId.icloud.hint, /app-specific password/);
  assert.deepEqual(presets.UNSUPPORTED.map(item => item.id), ['outlook']);
  assert.match(presets.UNSUPPORTED[0].reason, /OAuth/);
});

test('an account is checked: address, code, the preset, a custom server, the port and the encryption', () => {
  const ok = presets.normalizeAccount({ preset: 'qq', address: ' ann@qq.com ', password: 'code-1' });
  assert.deepEqual(ok, { address: 'ann@qq.com', preset: 'qq', password: 'code-1' });
  assert.throws(() => presets.normalizeAccount({ preset: 'qq', address: 'not-an-address', password: 'x' }), { code: 'MAIL_INVALID' });
  assert.throws(() => presets.normalizeAccount({ preset: 'qq', address: 'ann@qq.com' }), { code: 'MAIL_INVALID', message: /authorization code/ });
  assert.throws(() => presets.normalizeAccount({ preset: 'qq', address: 'ann@qq.com', password: 'a\nb' }), { code: 'MAIL_INVALID' });
  assert.throws(() => presets.normalizeAccount({ preset: 'nope', address: 'ann@qq.com', password: 'x' }), { code: 'MAIL_INVALID' });
  assert.throws(() => presets.normalizeAccount({ preset: 'outlook', address: 'ann@outlook.com', password: 'x' }), { code: 'MAIL_INVALID', message: /OAuth/ }, 'Outlook.com says why it does not work');
  assert.throws(() => presets.normalizeAccount({ preset: 'custom', address: 'ann@x.test', password: 'x' }), { code: 'MAIL_INVALID', message: /IMAP server/ });
  assert.throws(() => presets.normalizeAccount({ preset: 'custom', address: 'ann@x.test', password: 'x', host: 'bad host!' }), { code: 'MAIL_INVALID' });
  assert.throws(() => presets.normalizeAccount({ preset: 'custom', address: 'ann@x.test', password: 'x', host: 'imap.x.test', port: 70000 }), { code: 'MAIL_INVALID' });
  assert.throws(() => presets.normalizeAccount({ preset: 'custom', address: 'ann@x.test', password: 'x', host: 'imap.x.test', security: 'tls13' }), { code: 'MAIL_INVALID' });
  assert.deepEqual(presets.normalizeAccount({ preset: 'custom', address: 'ann@x.test', password: 'x', host: 'IMAP.X.test', port: '143', security: 'starttls' }), { address: 'ann@x.test', preset: 'custom', password: 'x', host: 'imap.x.test', port: 143, security: 'starttls' });
  assert.deepEqual(presets.normalizeAccount({ label: 'Work' }, { partial: true }), { label: 'Work' }, 'an edit may name one field');
});

test('the connection of an account: the preset server, a custom one, and no clear text to a remote server', () => {
  assert.deepEqual(presets.connectionOf({ preset: 'qq', address: 'ann@qq.com' }), { host: 'imap.qq.com', port: 993, security: 'ssl', username: 'ann@qq.com', idCommand: false, archive: null, hint: presets.presetOf('qq').hint });
  assert.equal(presets.connectionOf({ preset: '163', address: 'ann@163.com' }).idCommand, true);
  assert.equal(presets.connectionOf({ preset: 'gmail', address: 'ann@gmail.com', host: 'evil.test' }).host, 'imap.gmail.com', 'a preset ignores a host sent with it');
  assert.equal(presets.connectionOf({ preset: 'custom', address: 'ann@x.test', host: 'mail.x.test', security: 'starttls' }).port, 143);
  assert.equal(presets.connectionOf({ preset: 'custom', address: 'ann@x.test', host: '127.0.0.1', port: 1143, security: 'none' }).security, 'none');
  assert.throws(() => presets.connectionOf({ preset: 'custom', address: 'ann@x.test', host: 'mail.x.test', security: 'none' }), { code: 'MAIL_INVALID', message: /unencrypted/ });
});

test('what a page may see of an account never holds the code', () => {
  const view = presets.publicAccount({ id: 'ma-abcd1234', address: 'ann@qq.com', preset: 'qq', password: 'secret-code', label: 'Ann', createdAt: 'x' }, 2);
  assert.deepEqual(view.password, { set: true });
  assert.equal(JSON.stringify(view).includes('secret-code'), false);
  assert.equal(view.host, 'imap.qq.com');
  assert.equal(view.color, presets.COLORS[2]);
});

test('a message id names account, folder, UIDVALIDITY and UID and survives any folder name', () => {
  for (const folder of ['INBOX', '[Gmail]/All Mail', 'Archive.2026', '\u5df2\u53d1\u9001']) {
    const id = ids.makeId({ account: 'ma-abcd1234', folder, uidValidity: '1710000000', uid: 4521 });
    assert.match(id, /^ma-abcd1234\.[A-Za-z0-9_-]+\.1710000000\.4521$/);
    assert.deepEqual(ids.parseId(id), { account: 'ma-abcd1234', folder, uidValidity: '1710000000', uid: 4521 });
  }
  for (const bad of [null, '', 'x', 'ma-abcd1234.SU5CT1g.1.0', 'ma-abcd1234.SU5CT1g.x.1', 'ma-ABCD1234.SU5CT1g.1.1', 'ma-abcd1234..1.1', 'ma-abcd1234.SU5CT1g.1.1.1', 'ma-abcd1234.***.1.1']) assert.equal(ids.parseId(bad), null, String(bad));
});

test('message HTML is cleaned: no script, no handler, no script link, no form, no frame', () => {
  const dirty = '<html><head><title>t</title><script>alert(1)</script><style>@import url(http://e.test/x.css);p{color:red}</style></head><body onload="x()">'
    + '<p onclick="a()" style="color:blue">Hi <a href="javascript:alert(1)">bad</a> <a href="jav&#x61;script:alert(2)">bad2</a> <a href="https://ok.test/p">ok</a> <a href="data:text/html,x">data</a></p>'
    + '<form action="https://e.test"><input name="a"><button>go</button></form><iframe src="https://e.test"></iframe><object data="x"></object><svg><script>1</script></svg>'
    + '<img src="x" onerror="alert(3)"><img src="javascript:alert(4)"></body></html>';
  const { html } = mailHtml.sanitize(dirty);
  for (const bad of ['<script', 'alert', 'onclick', 'onload', 'onerror', 'javascript:', '<form', '<input', '<iframe', '<object', '<svg', '@import', 'data:text/html', '<head', '<title']) assert.equal(html.includes(bad), false, `${bad} is gone: ${html}`);
  assert.match(html, /<a href="https:\/\/ok\.test\/p" target="_blank" rel="noopener noreferrer">ok<\/a>/);
  assert.match(html, /<p style="color:blue">/);
  assert.match(html, /<style>p\{color:red\}<\/style>/);
});

test('images: remote ones are counted and flagged, data images stay, cid images become data URLs or go', () => {
  const page = '<img src="https://t.test/a.png"><img src="//t.test/b.png"><img src="data:image/png;base64,AAAA"><img src="cid:logo1"><img src="cid:missing"><div style="background:url(https://t.test/c.png)"></div><table background="https://t.test/d.png"></table>';
  const out = mailHtml.sanitize(page, { cids: { logo1: 'data:image/png;base64,BBBB' } });
  assert.equal(out.remoteImages, 4, 'two img, one style url, one background attribute');
  assert.match(out.html, /src="data:image\/png;base64,AAAA"/);
  assert.match(out.html, /src="data:image\/png;base64,BBBB"/);
  assert.equal(out.html.includes('cid:'), false);
  assert.match(out.html, /<img src="https:\/\/t\.test\/a\.png" referrerpolicy="no-referrer">/);
  assert.match(out.html, /<img src="https:\/\/t\.test\/b\.png"/, 'a protocol-relative image is https');
  assert.equal(mailHtml.sanitize('<p>no images</p>').remoteImages, 0);
});

test('the frame document has a CSP with no script and no network until the images are allowed', () => {
  const closed = mailHtml.frameDocument('<p>x</p>');
  const open = mailHtml.frameDocument('<p>x</p>', { images: true });
  assert.match(closed, /^<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy"/, 'the CSP comes first');
  for (const doc of [closed, open]) for (const rule of ["default-src 'none'", "script-src 'none'", "form-action 'none'", "base-uri 'none'", "connect-src 'none'", "frame-src 'none'"]) assert.ok(doc.includes(rule), rule);
  assert.match(closed, /img-src data:(?:;|")/);
  assert.equal(closed.includes('https:'), false);
  assert.match(open, /img-src data: https: http:/);
  assert.equal(mailHtml.FRAME_SANDBOX, 'allow-popups allow-popups-to-escape-sandbox', 'no scripts, forms or same origin');
  assert.equal(mailHtml.FRAME_SANDBOX.includes('allow-scripts'), false);
  assert.equal(mailHtml.FRAME_SANDBOX.includes('allow-same-origin'), false);
});

test('a text-only message is framed in the page\'s colours, under the same rules', () => {
  const look = { scheme: 'dark', background: '#121212', color: '#fff', link: '#90caf9', font: '"Roboto","Helvetica",sans-serif' };
  const doc = mailHtml.frameDocument('<p>x</p>', { look });
  assert.ok(doc.includes('color-scheme:dark') && doc.includes('background:#121212;color:#fff'));
  assert.ok(doc.includes(mailHtml.CSP_BASE), 'the same CSP');
  assert.equal(mailHtml.frameDocument('<p>x</p>', { look: { ...look, color: 'red}</style>' } }), mailHtml.frameDocument('<p>x</p>'), 'a value that is not a plain CSS value is not used');
  assert.equal(mailHtml.frameDocument('<p>x</p>').includes('#121212'), false, 'an HTML message keeps its white sheet');
});

test('a text-only message becomes HTML with its links', () => {
  const out = mailHtml.textToHtml('<b>hi</b> see https://a.test/x?y=1, ok');
  assert.match(out, /&lt;b&gt;hi&lt;\/b&gt;/);
  assert.match(out, /<a href="https:\/\/a\.test\/x\?y=1" target="_blank" rel="noopener noreferrer">https:\/\/a\.test\/x\?y=1<\/a>,/);
});

test('the parts of a body structure: attachments, the text part, the snippet', () => {
  const structure = {
    type: 'multipart/mixed', childNodes: [
      { part: '1', type: 'multipart/alternative', childNodes: [{ part: '1.1', type: 'text/plain', parameters: { charset: 'utf-8' }, encoding: 'base64', size: 20 }, { part: '1.2', type: 'text/html', encoding: 'quoted-printable', size: 90 }] },
      { part: '2', type: 'application/pdf', size: 5000, disposition: 'attachment', dispositionParameters: { filename: 'report.pdf' } },
      { part: '3', type: 'image/png', size: 300, disposition: 'inline', id: '<logo1>', dispositionParameters: { filename: 'logo.png' } },
    ],
  };
  assert.deepEqual(parse.attachmentsOf(structure), [
    { index: 1, part: '2', filename: 'report.pdf', contentType: 'application/pdf', size: 5000, inline: false, cid: '' },
    { index: 2, part: '3', filename: 'logo.png', contentType: 'image/png', size: 300, inline: true, cid: 'logo1' },
  ]);
  assert.equal(parse.textPartOf(structure).part, '1.1');
  assert.equal(parse.attachmentsOf({ type: 'text/plain', size: 4 }).length, 0, 'a plain message has none');
  const html = { type: 'text/html', encoding: 'quoted-printable', parameters: { charset: 'utf-8' } };
  assert.equal(parse.snippetOf(html, Buffer.from('<style>p{}</style><p>Caf=C3=A9 &amp; tea</p><br>next')), 'Café & tea next');
  assert.equal(parse.snippetOf({ type: 'text/plain', encoding: 'base64', parameters: { charset: 'utf-8' } }, Buffer.from(Buffer.from('Hello base64 world').toString('base64').slice(0, 21))), 'Hello base64 wo');
  assert.equal(parse.snippetOf({ type: 'text/plain', encoding: '7bit' }, Buffer.from('x'.repeat(300))).length, 140);
  assert.equal(parse.snippetOf({ type: 'text/plain', encoding: 'base64', parameters: { charset: 'gb2312' } }, Buffer.from(Buffer.from([0xc4, 0xe3, 0xba, 0xc3]).toString('base64'))), '\u4f60\u597d');
});

test('a preview is readable text: style code is taken out, a part cut in a style block or a comment too', () => {
  const html = { type: 'text/html', encoding: '7bit' };
  const plain = { type: 'text/plain', encoding: '7bit' };
  const snippet = (node, text) => parse.snippetOf(node, Buffer.from(text));
  assert.equal(snippet(html, '<html><head><style type="text/css">* { box-sizing: border-box; } body, table { margin: 0 }</style></head><body><p>Hello Ann</p>'), 'Hello Ann');
  assert.equal(snippet(html, '<style>* { box-sizing: border-box; } body, table, td { -webkit-text-size-adjust: 100%; } .wra'), '', 'cut inside a style block');
  assert.equal(snippet(html, '<p>Hi</p><!-- .x { color: red } <p>hidden'), 'Hi', 'cut inside a comment');
  assert.equal(snippet(html, '<head><meta charset="utf-8"><title>News</title><style><!-- p { margin: 0 } --></style></head><body>Hi there</body>'), 'Hi there');
  assert.equal(snippet(html, '<div>Sale</div><style>@media screen and (max-width: 600px) { .a { width: 100% !important } }</style><div>today</div>'), 'Sale today');
  assert.equal(snippet(plain, '* { box-sizing: border-box; } body, table { margin: 0; padding: 0; } Your order has shipped.'), 'Your order has shipped.');
  assert.equal(snippet(plain, '@media screen { .wrap { width: 600px !important } } table{border-collapse:collapse} Your year'), 'Your year');
  assert.equal(snippet(plain, 'Hello /* a note */ .footer { color: #333; font-size: 12px'), 'Hello');
  assert.equal(snippet(plain, '@import url("x.css"); .a{color:red}Done'), 'Done');
  // Ordinary text with braces or colons stays.
  for (const text of ['Call me {soon}: it is urgent', 'The config is {"color": "red"} now', 'if (x) { return a; }', 'Meet @ noon: table 4', 'a { b }']) assert.equal(snippet(plain, text), text);
});
