'use strict';
// "Editing in the page" (docs/design/prototype-editing.md): the edit model over a screen's source (lib/prototype-edit.js), the draft with undo, redo and the
// merge with a newer version (scripts/h5-shell/prototype-edit-model.mjs), and the save through the service with baseVersion.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const edit = require('../lib/prototype-edit');
const { BRIDGE, srcdocOf } = require('../lib/prototype-doc');
const { createPrototypeService } = require('../services/prototype');

const SOURCE = `<!doctype html>
<title>Home</title>
<body class="page">
  <!-- keep me -->
  <ul class="list">
    <li>One
    <li>Two
  </ul>
  <p>Hello <b>there</b></p>
  <button class="btn primary" data-go="menu"  style="background: url('data:image/png;base64,AA;BB'); color:red">  Order now </button>
  <svg viewBox="0 0 2 2"><path d="M0"/></svg>
  <img src=x.png>
</body>
`;
const eidOf = (html, label) => {
  for (let eid = 1; eid < 40; eid += 1) { const about = edit.describeElement(html, eid); if (about && about.label.startsWith(label)) return eid; }
  return assert.fail(`no element ${label}`);
};

test('the marked copy carries a number per element, the source itself nothing', () => {
  const marked = edit.markSource(SOURCE);
  assert.ok(marked.includes(`<body class="page" ${edit.MARK}="1">`));
  assert.ok(!marked.includes(`<path ${edit.MARK}`) && !marked.includes(`<title ${edit.MARK}`), 'nothing inside an svg or the head is selectable');
  assert.equal(marked.replace(new RegExp(` ${edit.MARK}="\\d+"`, 'g'), ''), SOURCE);
  const about = edit.describeElement(SOURCE, eidOf(SOURCE, 'button'));
  assert.equal(about.label, 'button.btn.primary');
  assert.equal(about.text, 'Order now');
  assert.equal(about.leaf, true);
  assert.equal(about.style.color, 'red');
});

test('a style change writes the inline style and leaves every other byte', () => {
  const eid = eidOf(SOURCE, 'button');
  const next = edit.setStyle(SOURCE, eid, 'font-size', '20').html;
  assert.ok(next.includes(`style="background: url('data:image/png;base64,AA;BB'); color: red; font-size: 20px"`), 'a ";" inside a value is kept');
  assert.equal(next.replace(/style="[^"]*"/, ''), SOURCE.replace(/style="[^"]*"/, ''));
  const li = eidOf(SOURCE, 'li');
  const padded = edit.setStyle(edit.setStyle(SOURCE, li, 'padding-left', '2px').html, li, 'padding', '8 16');
  assert.ok(padded.html.includes('<li style="padding: 8px 16px">One'), 'a shorthand takes its longhands with it');
  assert.equal(edit.setStyle(padded.html, li, 'padding', '').html, SOURCE, 'an empty value removes it, and the attribute with it');
  assert.ok(edit.setStyle(SOURCE, li, 'color', 'red; position: fixed').html.includes('style="color: red position: fixed"'), 'a value cannot add declarations');
  assert.ok(edit.setStyle(SOURCE, eidOf(SOURCE, 'img'), 'width', '10').html.includes('<img src=x.png style="width: 10px">'));
});

test('a text change is escaped, keeps the white space around it, and needs one run of text', () => {
  const eid = eidOf(SOURCE, 'button');
  assert.ok(edit.setText(SOURCE, eid, 'Pay <now> & go').html.includes('>  Pay &lt;now&gt; &amp; go </button>'));
  const p = eidOf(SOURCE, 'p');
  assert.ok(edit.setText(SOURCE, p, 'Hi').html.includes('<p>Hi <b>there</b></p>'), 'the one run beside a child element');
  assert.equal(edit.describeElement(SOURCE, eidOf(SOURCE, 'ul')).text, null);
  assert.equal(edit.setText(SOURCE, eidOf(SOURCE, 'ul'), 'x').html, SOURCE);
});

test('delete, duplicate and move among siblings, also with end tags left out', () => {
  const one = eidOf(SOURCE, 'li');
  assert.ok(!edit.removeElement(SOURCE, one).html.includes('One'));
  const copied = edit.duplicateElement(SOURCE, one);
  assert.equal(copied.html.match(/<li>One<\/li>/g).length, 2);
  assert.equal(edit.describeElement(copied.html, copied.eid).text, 'One');
  assert.ok(copied.eid > one);
  const moved = edit.moveElement(SOURCE, one, 1);
  assert.ok(/<li>Two<\/li>\s+<li>One<\/li>\s+<\/ul>/.test(moved.html));
  assert.equal(edit.describeElement(moved.html, moved.eid).text, 'One');
  assert.equal(edit.moveElement(SOURCE, one, -1).html, SOURCE, 'the first has nothing before it');
  assert.equal(edit.removeElement(SOURCE, 1).html, SOURCE, 'the body stays');
});

test('the draft: undo, redo, typing as one step, and the merge with a newer version', async () => {
  const model = await import('../scripts/h5-shell/prototype-edit-model.mjs');
  const proto = { version: 3, css: 'a{}', start: 'home', screens: [{ id: 'home', name: 'Home', html: SOURCE }, { id: 'menu', name: 'Menu', html: '<p>Menu</p>' }] };
  const eid = eidOf(SOURCE, 'button');
  let draft = model.startDraft(proto);
  assert.equal(model.isDirty(draft), false);
  draft = model.applyOperation(draft, 'home', eid, { op: 'text', value: 'P' }, 1000).draft;
  draft = model.applyOperation(draft, 'home', eid, { op: 'text', value: 'Pay' }, 1200).draft;
  assert.equal(draft.past.length, 1, 'typing is one step');
  draft = model.applyOperation(draft, 'home', eid, { op: 'remove' }, 1300).draft;
  assert.equal(draft.past.length, 2);
  draft = model.stepHistory(draft, 'undo', 'home', 0).draft;
  draft = model.stepHistory(draft, 'undo', 'home', 0).draft;
  assert.equal(model.isDirty(draft), false);
  assert.equal(model.stepHistory(draft, 'undo', 'home', 0), null);
  draft = model.stepHistory(draft, 'redo', 'home', 0).draft;
  assert.ok(model.htmlOf(draft, 'home').includes('  Pay '));
  assert.deepEqual(model.changedScreens(draft), ['home']);
  const body = model.saveBody(draft);
  assert.equal(body.baseVersion, 3);
  assert.equal(body.message, 'Edited in the page');
  assert.ok(!JSON.stringify(body).includes(edit.MARK) && !body.screens[0].html.includes('<script'), 'no mark and no bridge in what is saved');

  const other = { ...proto, version: 4, css: 'b{}', screens: [proto.screens[0], { id: 'menu', name: 'Menu', html: '<p>New menu</p>' }] };
  const merged = model.rebase(draft, other);
  assert.deepEqual(merged.conflicts, []);
  assert.equal(merged.draft.base.version, 4);
  assert.equal(model.saveBody(merged.draft).css, 'b{}');
  assert.equal(merged.draft.screens[1].html, '<p>New menu</p>');
  assert.ok(merged.draft.screens[0].html.includes('Pay'));
  assert.deepEqual(model.rebase(draft, { ...proto, version: 4, screens: [{ id: 'home', name: 'Home', html: '<p>x</p>' }] }), { conflicts: ['Home'], draft: null });
});

test('saving is a push with baseVersion: a push in between gives PROTOTYPE_CONFLICT and nothing is written', async () => {
  const model = await import('../scripts/h5-shell/prototype-edit-model.mjs');
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'proto-edit-'));
  try {
    const service = createPrototypeService({ dataDir, log: () => {} });
    const made = await service.create({ title: 'Edit me' });
    const first = await service.push(made.id, { screens: [{ id: 'home', name: 'Home', html: SOURCE }] });
    const draft = model.applyOperation(model.startDraft(first), 'home', eidOf(SOURCE, 'button'), { op: 'style', property: 'color', value: 'blue' }).draft;
    const saved = await service.push(made.id, model.saveBody(draft));
    assert.equal(saved.version, 2);
    assert.equal(saved.versions[1].message, 'Edited in the page');
    assert.ok(saved.screens[0].html.includes('color: blue'));
    await assert.rejects(service.push(made.id, model.saveBody(draft)), error => error.code === 'PROTOTYPE_CONFLICT' && error.statusCode === 409);
    assert.equal((await service.get(made.id)).version, 2);
  } finally { fs.rmSync(dataDir, { recursive: true, force: true }); }
});

test('the bridge is valid script and its edit mode only shows: it sends no source back', () => {
  new Function(BRIDGE); // eslint-disable-line no-new-func -- parsed, not run
  assert.ok(BRIDGE.includes('tagent-proto-edit-selected'));
  assert.ok(!/post\(\{ type: 'tagent-proto-edit-[a-z-]+'[^}]*(innerHTML|outerHTML)/.test(BRIDGE));
  assert.ok(srcdocOf({ html: edit.markSource('<p>a</p>') }).includes(`<p ${edit.MARK}="1">a</p>`));
});
