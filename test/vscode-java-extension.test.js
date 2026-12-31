// The VS Code side of the Java "Go to Definition" (plugins/vscode/t-agent-vscode/extension.js) with a fake `vscode` module: registration, the lazy
// path index, open documents, the watcher, the setting, cancellation and the rebuild command. No real VS Code.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');

const EXTENSION = path.join(__dirname, '..', 'plugins', 'vscode', 't-agent-vscode');
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tjext-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const uri = fsPath => ({ scheme: 'file', fsPath, toString: () => `file://${fsPath}` });
const write = (relative, text) => {
  const file = path.join(root, relative);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return file;
};
const walk = dir => fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));

function fakeVscode() {
  const state = { finds: 0, findArgs: [], status: [], messages: [], enabled: true, documents: [], commands: {}, events: {}, providers: [], findDelay: null };
  const event = name => (handler) => { state.events[name] = handler; return { dispose() {} }; };
  const vscode = {
    StatusBarAlignment: { Left: 1 },
    Uri: { file: uri },
    Range: class { constructor(a, b, c, d) { this.start = { line: a, character: b }; this.end = { line: c, character: d }; } },
    Location: class { constructor(u, r) { this.uri = u; this.range = r; } },
    languages: { registerDefinitionProvider: (selector, provider) => { state.providers.push({ selector, provider }); return { dispose() {} }; } },
    // The Git view registers beside the Java feature; test/vscode-git-actions.test.js covers it.
    commands: { registerCommand: (name, run) => { state.commands[name] = run; return { dispose() {} }; } },
    window: {
      registerWebviewViewProvider: () => ({ dispose() {} }),
      createStatusBarItem: () => { const item = { text: '', shown: false, disposed: false, show() { this.shown = true; }, dispose() { this.disposed = true; } }; state.status.push(item); return item; },
      setStatusBarMessage: text => state.messages.push(text),
    },
    workspace: {
      workspaceFolders: [{ uri: uri(root) }],
      get textDocuments() { return state.documents; },
      getConfiguration: () => ({ get: () => state.enabled }),
      findFiles: async (...args) => {
        state.finds += 1;
        state.findArgs.push(args);
        if (state.findDelay) await state.findDelay;
        return walk(root).filter(f => f.endsWith('.java')).map(uri);
      },
      createFileSystemWatcher: () => ({ onDidCreate: event('create'), onDidDelete: event('delete'), dispose() {} }),
      registerTextDocumentContentProvider: () => ({ dispose() {} }),
      onDidSaveTextDocument: () => ({ dispose() {} }),
      onDidChangeWorkspaceFolders: event('folders'),
      onDidRenameFiles: event('rename'),
    },
  };
  return { vscode, state };
}

function activate() {
  const { vscode, state } = fakeVscode();
  const load = Module._load;
  Module._load = function (request, ...rest) { return request === 'vscode' ? vscode : load.call(this, request, ...rest); };
  try {
    delete require.cache[require.resolve(path.join(EXTENSION, 'extension.js'))];
    require(path.join(EXTENSION, 'extension.js')).activate({ subscriptions: [] });
  } finally { Module._load = load; }
  return { state, provider: state.providers[0].provider };
}

// A text document with the cursor at `@@`.
function documentOf(file, marked) {
  const offset = marked.indexOf('@@');
  const text = marked.replace('@@', '');
  return { document: { uri: uri(file), version: 1, getText: () => text, offsetAt: () => offset }, position: {} };
}
const token = (cancelled = false) => ({ isCancellationRequested: cancelled, onCancellationRequested: () => ({ dispose() {} }) });
const ask = (provider, file, marked, t = token()) => { const d = documentOf(file, marked); return provider.provideDefinition(d.document, d.position, t); };

const A = 'package p; class A { void local() {} void go(B b) { b.run(); local(); } }';
const fileA = write('src/main/java/p/A.java', A);
const fileB = write('src/main/java/p/B.java', 'package p; class B {\n  void run() {}\n}\n');
write('target/classes/p/B.java', 'package p; class B { void run() {} }');

test('registers for Java files and answers with the range of the name; the index is built once, and only when needed', async () => {
  const { state, provider } = activate();
  assert.deepEqual(state.providers[0].selector, { language: 'java', scheme: 'file' });
  const same = await ask(provider, fileA, A.replace('local();', 'loc@@al();'));
  assert.equal(state.finds, 0, 'a jump inside the file needs no index');
  assert.equal(same.length, 1);
  assert.equal(same[0].uri.fsPath, fileA);

  const [one, two] = await Promise.all([ask(provider, fileA, A.replace('b.run', 'b.ru@@n')), ask(provider, fileA, A.replace('b.run', 'b.r@@un'))]);
  assert.equal(state.finds, 1);
  assert.deepEqual(state.findArgs[0], ['**/*.java', '**/{node_modules,.git}/**']);
  assert.equal(one.length, 1, 'the copy under target/ is not indexed');
  assert.equal(one[0].uri.fsPath, fileB);
  assert.deepEqual([one[0].range.start, one[0].range.end], [{ line: 1, character: 7 }, { line: 1, character: 10 }]);
  assert.equal(two[0].uri.fsPath, fileB);
  assert.ok(state.status.length === 1 && state.status[0].shown && state.status[0].disposed, 'a status bar item while indexing');
});

test('an unsaved open document is read from the editor', async () => {
  const { state, provider } = activate();
  const open = { uri: uri(fileB), version: 7, getText: () => 'package p; class B {\n\n\n  void run() {}\n}\n' };
  state.documents = [open];
  const first = await ask(provider, fileA, A.replace('b.run', 'b.ru@@n'));
  assert.equal(first[0].range.start.line, 3);
  state.documents = [];
  const after = await ask(provider, fileA, A.replace('b.run', 'b.ru@@n'));
  assert.equal(after[0].range.start.line, 1, 'closed: the file on disk');
});

test('new and deleted files are followed, a folder rename and the command rebuild the index', async () => {
  const { state, provider } = activate();
  const source = 'package p; class A { C@@ c; }';
  assert.deepEqual(await ask(provider, fileA, source), []);
  const fileC = write('src/main/java/p/C.java', 'package p; class C {}');
  state.events.create(uri(fileC));
  assert.equal((await ask(provider, fileA, source)).length, 1);
  state.events.delete(uri(fileC));
  assert.deepEqual(await ask(provider, fileA, source), []);
  assert.equal(state.finds, 1);
  state.events.rename({ files: [{ newUri: uri(path.join(root, 'src')) }] });
  assert.equal((await ask(provider, fileA, source)).length, 1);
  assert.equal(state.finds, 2);
  state.events.rename({ files: [{ newUri: uri(fileC) }] });
  await state.commands['tagent.java.rebuildIndex']();
  assert.equal(state.finds, 3);
  assert.match(state.messages[0], /Java index: 3 files/);
  fs.rmSync(fileC);
});

test('switched off, or cancelled, there is no answer; a cancelled request does not stop the index', async () => {
  const { state, provider } = activate();
  state.enabled = false;
  assert.equal(await ask(provider, fileA, A.replace('b.run', 'b.ru@@n')), undefined);
  state.enabled = true;
  assert.equal(await ask(provider, fileA, A.replace('b.run', 'b.ru@@n'), token(true)), undefined);

  let release;
  state.findDelay = new Promise(resolve => { release = resolve; });
  let cancel;
  const waiting = { isCancellationRequested: false, onCancellationRequested: (handler) => { cancel = handler; return { dispose() {} }; } };
  const asked = ask(provider, fileA, A.replace('b.run', 'b.ru@@n'), waiting);
  await new Promise(resolve => setImmediate(resolve));
  cancel();
  assert.equal(await asked, undefined);
  release();
  assert.equal((await ask(provider, fileA, A.replace('b.run', 'b.ru@@n'))).length, 1);
});

test('the package: code only for Java, no dependencies, works without trust, the setting and the command', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(EXTENSION, 'package.json'), 'utf8'));
  const manifest = JSON.parse(fs.readFileSync(path.join(EXTENSION, 'manifest.json'), 'utf8'));
  assert.equal(pkg.version, manifest.version);
  assert.equal(pkg.main, './extension.js');
  assert.ok(pkg.activationEvents.includes('onLanguage:java'));
  assert.equal(pkg.dependencies, undefined);
  assert.deepEqual(pkg.extensionKind, ['workspace']);
  assert.equal(pkg.capabilities.untrustedWorkspaces.supported, 'limited', 'the Git view is off there, the Java part is not');
  assert.equal(pkg.contributes.configuration.properties['tagent.java.definition.enabled'].default, true);
  assert.equal(pkg.contributes.commands[0].command, 'tagent.java.rebuildIndex');
  // The Java part only; git/ runs git and has its own tests.
  // It only reads: no module that runs programs or opens connections, and no writing call.
  for (const file of [path.join(EXTENSION, 'extension.js'), ...walk(path.join(EXTENSION, 'java'))]) {
    const code = fs.readFileSync(file, 'utf8');
    for (const name of code.matchAll(/require\('([^']+)'\)/g)) assert.ok(['node:fs', 'vscode'].includes(name[1]) || name[1].startsWith('./'), `${file}: ${name[1]}`);
    assert.doesNotMatch(code, /\b(writeFile|appendFile|unlink|mkdir|rename|rm)(Sync)?\(|fetch\(|process\.env/, file);
  }
});
