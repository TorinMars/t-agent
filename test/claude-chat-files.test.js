// The files an answer of a Claude chat references ("Files in an answer" in docs/design/claude-chat-page.md): which targets are files and what
// the renderer writes for them.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const root = path.join(__dirname, '..');
const load = file => import(pathToFileURL(path.join(root, file)).href);
let render;
let files;

test.before(async () => {
  global.window = { marked: require('../public/vendor/marked/marked-15.0.12.min.js') };
  files = await load('scripts/h5-shell/chat/chat-files.mjs');
  const { renderChatMarkdown } = await load('scripts/h5-shell/chat/chat-markdown.mjs');
  render = (source, cwd = '/work/demo') => renderChatMarkdown(source, null, 'Copy', cwd);
});

const unescape = value => value.replace(/&quot;/g, '"').replace(/&#39;/g, '\'').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const refs = html => [...html.matchAll(/<span class="h5-chat-ref"([^>]*)><\/span>/g)].map(match => Object.fromEntries([...match[1].matchAll(/data-(\w+)="([^"]*)"/g)].map(([, name, value]) => [name, unescape(value)])));

test('a local picture, a relative path and a file:// address become pictures of the session machine', () => {
  assert.deepEqual(refs(render('![Before](/tmp/a/before.png)')), [{ type: 'picture', src: '/tmp/a/before.png', name: 'before.png', caption: 'Before' }]);
  assert.deepEqual(refs(render('![x](shots/../out/after.JPG)')).map(item => item.src), ['/work/demo/out/after.JPG']);
  assert.deepEqual(refs(render('![](file:///tmp/my%20shot.webp)')).map(item => [item.src, item.caption]), [['/tmp/my shot.webp', '']]);
  assert.deepEqual(refs(render('[chart](./chart.svg)', '')).map(item => [item.type, item.src]), [['picture', './chart.svg']]);
  const two = render('![a](/a.png)\n![b](/b.png)');
  assert.match(two, /^<div class="h5-chat-files">/);
  assert.equal(refs(two).length, 2);
  assert.match(render('See ![a](/a.png) here'), /^<p>See <span class="h5-chat-ref"/);
});

test('video, audio, PDF and other links become file chips with their kind', () => {
  const html = render('[demo](/tmp/demo.mp4) [talk](/tmp/talk.mp3)\n[report](/tmp/report.pdf) **[log](/tmp/run.log)** [code](src/a.js:42)');
  assert.deepEqual(refs(html).map(item => [item.type, item.kind, item.src, item.name]), [
    ['file', 'video', '/tmp/demo.mp4', 'demo'], ['file', 'audio', '/tmp/talk.mp3', 'talk'], ['file', 'pdf', '/tmp/report.pdf', 'report'],
    ['file', 'other', '/tmp/run.log', 'log'], ['file', 'other', '/work/demo/src/a.js', 'code'],
  ]);
  assert.equal(refs(render('![clip](/tmp/clip.mov)'))[0].type, 'file');
  assert.equal(refs(html)[4].line, '42');
});

test('a file link inside a sentence stays a link; alone in its paragraph or list item it is a chip', () => {
  const sentence = render('See [chat-rows.jsx:516](scripts/a.jsx:516) for the row, and [the shot](/tmp/s.png).');
  assert.equal(refs(sentence).length, 0);
  assert.match(sentence, /<a class="h5-chat-filelink" role="link" tabindex="0" data-file="\/work\/demo\/scripts\/a\.jsx" data-line="516" title="[^"]*">chat-rows\.jsx:516<\/a>/);
  assert.doesNotMatch(sentence, /href=|<img| src=/);
  assert.match(sentence, /data-file="\/tmp\/s\.png" title/);
  const list = render('- [a](/tmp/a.zip)\n- see [b](/tmp/b.zip)\n\n- [c](/tmp/c.zip)');
  assert.deepEqual(refs(list).map(item => item.name), ['a', 'c']);
  assert.match(list, /see <a class="h5-chat-filelink"/);
  assert.deepEqual(refs(render('- [a](/tmp/a.zip)\n- two')).map(item => item.name), ['a']);
  for (const source of ['# [a](/tmp/a.zip)', '| x |\n| - |\n| [a](/tmp/a.zip) |', 'Text:\n[a](/tmp/a.zip)', '[a](/tmp/a.zip).']) assert.equal(refs(render(source)).length, 0, source);
  // A picture stays a thumbnail inside a sentence; a web picture link there stays a web link.
  assert.equal(refs(render('See ![a](/a.png) here'))[0].type, 'picture');
  const web = render('See [logo](https://example.com/logo.png) here');
  assert.equal(refs(web).length, 0);
  assert.match(web, /<a href="https:\/\/example.com\/logo.png"/);
});

test('a path with spaces in angle brackets reaches the renderer whole', () => {
  assert.deepEqual(refs(render('![cap](</tmp/my shots/a b.png>)')).map(item => [item.type, item.src]), [['picture', '/tmp/my shots/a b.png']]);
  assert.deepEqual(refs(render('[name](</tmp/my docs/the file.pdf>)')).map(item => [item.kind, item.src]), [['pdf', '/tmp/my docs/the file.pdf']]);
  assert.match(render('open [it](<docs/a b.md>) now'), /data-file="\/work\/demo\/docs\/a b\.md"/);
});

test('a web address is never a source in the output; a picture is a placeholder, other links stay links', () => {
  const html = render('![cat](https://example.com/cat.png) ![noext](https://example.com/x?id=1) [logo](https://example.com/logo.png)');
  assert.deepEqual(refs(html).map(item => [item.type, item.name, item.src]), [
    ['web', 'example.com', 'https://example.com/cat.png'], ['web', 'example.com', 'https://example.com/x?id=1'], ['web', 'example.com', 'https://example.com/logo.png'],
  ]);
  assert.doesNotMatch(html, /<img|\ssrc=|<a /);
  const link = render('[the page](https://example.com/report.pdf) and https://example.com/a.png');
  assert.equal(refs(link).length, 0);
  assert.match(link, /<a href="https:\/\/example.com\/report.pdf" target="_blank" rel="noopener noreferrer">the page<\/a>/);
  assert.match(link, /<a href="https:\/\/example.com\/a.png"/);
  const badge = render('[![b](https://example.com/b.png)](https://example.com/repo)');
  assert.equal(refs(badge).length, 1);
  assert.match(badge, /<a href="https:\/\/example.com\/repo"/);
});

test('anchors, other schemes and words are not files', () => {
  for (const source of ['[a](#part)', '[a](mailto:x@example.com)', '[a](javascript:alert(1))', '![a](data:image/png;base64,AA)', '[a](TODO)', '[a](//host/x.png)', '`[a](/x.png)`', 'a bare /tmp/x.png path']) {
    assert.equal(refs(render(source)).length, 0, source);
  }
});

test('a target and a caption are escaped', () => {
  const html = render('![say "hi" <b>](</tmp/a"<x>\'.png>)');
  assert.doesNotMatch(html, /<b>|<x>|data-src="[^"]*"[^ >]/);
  assert.deepEqual(refs(html), [{ type: 'picture', src: '/tmp/a"<x>\'.png', name: 'a"<x>\'.png', caption: 'say "hi" <b>' }]);
  const chip = render('[a"onclick="x](/tmp/f.zip)');
  assert.doesNotMatch(chip, /onclick="x/);
});

test('an unfinished token of a streaming answer is only text', () => {
  for (const source of ['![a](/tmp/a.png', '![a](/tmp/', '![a', '[name](/tmp/a.mp4', '![a](https://example.com/a.p']) {
    const html = render(source);
    assert.equal(refs(html).length, 0, source);
    assert.doesNotMatch(html, /<img/);
  }
});

test('the storage host of the upload service', () => {
  const config = service => ({ uploadProvider: 'oss', providers: { oss: service } });
  assert.equal(files.storageHost(config({ publicBaseUrl: 'https://Files.example.com/base' })), 'files.example.com');
  assert.equal(files.storageHost(config({ bucket: 'b', region: 'oss-cn-x' })), 'b.oss-cn-x.aliyuncs.com');
  assert.equal(files.storageHost({ uploadProvider: 'cos', providers: { cos: { bucket: 'b-1', region: 'ap-x' } } }), 'b-1.cos.ap-x.myqcloud.com');
  assert.equal(files.storageHost({ uploadProvider: '', providers: {} }), null);
  assert.equal(files.onStorage('https://files.example.com/a.png', 'files.example.com'), true);
  assert.equal(files.onStorage('http://files.example.com/a.png', 'files.example.com'), false);
  assert.equal(files.onStorage('https://files.example.com.evil.test/a.png', 'files.example.com'), false);
  assert.equal(files.sizeWords(1536), '2 KB');
});
