// Retrace ("Retrace" in docs/design/android-crash-reports.md, lib/crash-retrace.js): R8's mapping on a small fixture (class renames, method line ranges with the
// original ranges, inlined frames, 0:0 lines, members without a range, source files) and on the stack text of a crash. No file, no network.
const test = require('node:test');
const assert = require('node:assert/strict');
const retrace = require('../lib/crash-retrace');

const MAPPING = [
  '# compiler: R8',
  '# {"id":"com.android.tools.r8.mapping","version":"2.2"}',
  'local.tagent.android.MusicAdapter -> a.b:',
  '# {"id":"sourceFile","fileName":"MusicRows.kt"}',
  '    int count -> a',
  '    1:3:void <init>(int):10:12 -> <init>',
  '    4:9:android.view.View onCreateViewHolder(android.view.ViewGroup,int):80:85 -> onCreateViewHolder',
  '    10:12:android.view.View local.tagent.android.Rows.inflate(int):40:40 -> onCreateViewHolder',
  '    10:12:android.view.View onCreateViewHolder(android.view.ViewGroup,int):90:90 -> onCreateViewHolder',
  '    21:21:void helper():0:0 -> c',
  '    void plain() -> d',
  '      # {"id":"com.android.tools.r8.synthesized"}',
  'local.tagent.android.Rows -> a.c:',
  '# {"id":"sourceFile","fileName":"Rows.kt"}',
  '    1:1:void bind():5:5 -> a',
  'local.tagent.android.Synth$$ExternalSyntheticLambda0 -> a.d:',
  '# {"id":"sourceFile","fileName":"R8$$SyntheticClass"}',
  '    1:1:void run():0:0 -> run',
  'java.lang.Keep -> java.lang.Keep:',
  '',
].join('\n');
const mapping = retrace.parseMapping(MAPPING);

test('a frame gets its class, its method and the original line (the range shifts)', () => {
  const [frame] = retrace.retraceFrame(mapping, { cls: 'a.b', method: 'onCreateViewHolder', file: 'MusicRows.kt', line: 5 });
  assert.deepEqual(frame, { cls: 'local.tagent.android.MusicAdapter', method: 'onCreateViewHolder', file: 'MusicRows.kt', line: 81, retraced: true });
  assert.equal(retrace.retraceFrame(mapping, { cls: 'a.b', method: '<init>', file: 'X.kt', line: 3 })[0].line, 12);
  assert.equal(retrace.retraceFrame(mapping, { cls: 'a.b', method: 'onCreateViewHolder', file: 'X.kt', line: 9 })[0].line, 85);
});

test('an inlined call gives its frames, the innermost first, the inlined class with its own source file', () => {
  const frames = retrace.retraceFrame(mapping, { cls: 'a.b', method: 'onCreateViewHolder', file: 'MusicRows.kt', line: 11 });
  assert.deepEqual(frames.map(f => `${f.cls}.${f.method}(${f.file}:${f.line})`), [
    'local.tagent.android.Rows.inflate(Rows.kt:40)',
    'local.tagent.android.MusicAdapter.onCreateViewHolder(MusicRows.kt:90)',
  ]);
});

test('a line the mapping calls 0:0 has no line; a member without a range keeps the line; an unknown method keeps its name', () => {
  const [none] = retrace.retraceFrame(mapping, { cls: 'a.b', method: 'c', file: 'MusicRows.kt', line: 21 });
  assert.equal(none.line, null);
  assert.equal(none.method, 'helper');
  const [plain] = retrace.retraceFrame(mapping, { cls: 'a.b', method: 'd', file: 'MusicRows.kt', line: 7 });
  assert.deepEqual([plain.method, plain.line], ['plain', 7]);
  const [unknownMethod] = retrace.retraceFrame(mapping, { cls: 'a.b', method: 'zz', file: 'MusicRows.kt', line: 7 });
  assert.deepEqual([unknownMethod.cls, unknownMethod.method], ['local.tagent.android.MusicAdapter', 'zz']);
  const [outside] = retrace.retraceFrame(mapping, { cls: 'a.b', method: 'onCreateViewHolder', file: 'MusicRows.kt', line: 99 });
  assert.equal(outside.method, 'onCreateViewHolder', 'a line outside every range still gets the name');
});

test('a class that is not in the mapping is left as it is', () => {
  const frame = { cls: 'android.view.View', method: 'draw', file: 'View.java', line: 3 };
  assert.deepEqual(retrace.retraceFrame(mapping, frame), [{ ...frame, retraced: false }]);
});

test('the stack text: headers and frames are put back, other lines and the "at" prefix stay, a frame without "at" works too', () => {
  const stack = [
    'android.view.InflateException: Error inflating',
    'Caused by: a.c: boom',
    '  at a.b.onCreateViewHolder(MusicRows.kt:11)',
    '  at android.view.View.draw(View.java:3)',
    'a.b.d(Foo.kt:7)',
    '  at java.lang.Thread.run(Native Method)',
    '  ... 12 more',
    'Suppressed: java.lang.RuntimeException',
  ].join('\n');
  const result = retrace.retraceStack(mapping, stack);
  assert.deepEqual(result.text.split('\n'), [
    'android.view.InflateException: Error inflating',
    'Caused by: local.tagent.android.Rows: boom',
    '  at local.tagent.android.Rows.inflate(Rows.kt:40)',
    '  at local.tagent.android.MusicAdapter.onCreateViewHolder(MusicRows.kt:90)',
    '  at android.view.View.draw(View.java:3)',
    'local.tagent.android.MusicAdapter.plain(MusicRows.kt:7)',
    '  at java.lang.Thread.run(Native Method)',
    '  ... 12 more',
    'Suppressed: java.lang.RuntimeException',
  ]);
  assert.equal(result.frames, 2);
  assert.equal(result.classes, 1);
});

test('a synthetic class keeps the file of the frame; a class with no source file in the mapping gets its name', () => {
  const [synthetic] = retrace.retraceFrame(mapping, { cls: 'a.d', method: 'run', file: 'MusicRows.kt', line: 1 });
  assert.equal(synthetic.cls, 'local.tagent.android.Synth$$ExternalSyntheticLambda0');
  assert.equal(synthetic.file, 'MusicRows.kt');
});

test('frames, the first frame of the app and the root cause of a stack text', () => {
  const stack = 'java.lang.RuntimeException: a\n  at android.os.Handler.dispatchMessage(Handler.java:1)\n  at local.tagent.android.Foo.bar(Foo.kt:9)\nCaused by: java.lang.IllegalStateException: b\n  at x.y.Z.q(Z.java:2)\nSuppressed: java.lang.Error: c\n';
  assert.equal(retrace.framesOf(stack).length, 3);
  assert.deepEqual(retrace.firstAppFrame(stack), { cls: 'local.tagent.android.Foo', method: 'bar', file: 'Foo.kt', line: 9 });
  assert.equal(retrace.firstAppFrame('java.lang.Error\n  at a.b.C.d(C.java:1)\n'), null);
  assert.equal(retrace.rootClassOf(stack), 'java.lang.IllegalStateException');
  assert.equal(retrace.rootClassOf('java.lang.Error: x\n'), 'java.lang.Error');
  assert.equal(retrace.rootClassOf(''), null);
  assert.equal(retrace.frameText({ cls: 'a.B', method: 'c', file: 'B.kt', line: null }), 'a.B.c(B.kt)');
});

test('an empty or damaged mapping retraces nothing and does not throw', () => {
  const empty = retrace.parseMapping('');
  assert.equal(empty.classes.size, 0);
  assert.equal(retrace.retraceStack(empty, 'x.Y: m\n  at a.b.c(D.kt:1)').text, 'x.Y: m\n  at a.b.c(D.kt:1)');
  assert.equal(retrace.parseMapping('garbage\n  more garbage\n').classes.size, 0);
});
