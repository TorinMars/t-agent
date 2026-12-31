// The extension's entry: the Git view (git/) and the VS Code side of "Go to Definition" for Java. For Java it registers the provider, keeps the path
// index of the workspace's .java files and hands requests to java/resolve.js; that part only reads files.
'use strict';
const fs = require('node:fs');
const vscode = require('vscode');
const gitView = require('./git/view');
const { isIndexed, createPathIndex, normalize } = require('./java/index');
const { createFileCache } = require('./java/files');
const { createResolver, Cancelled } = require('./java/resolve');

const CHUNK = 2000;
const yieldToHost = () => new Promise(resolve => setImmediate(resolve));

// A path inside its workspace folder (the whole path when it is in none).
function relativeTo(folders, file) {
  const folder = folders.find(root => file.startsWith(`${root}/`));
  return folder ? file.slice(folder.length + 1) : file;
}
const folderPaths = () => (vscode.workspace.workspaceFolders || []).filter(f => f.uri.scheme === 'file').map(f => normalize(f.uri.fsPath).replace(/\/$/, ''));

function createIndexer() {
  let index = createPathIndex();
  let building = null;
  let generation = 0;

  async function build(run, into) {
    const status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left);
    status.text = '$(sync~spin) Indexing Java files';
    status.show();
    try {
      const uris = await vscode.workspace.findFiles('**/*.java', '**/{node_modules,.git}/**');
      const folders = folderPaths();
      for (let i = 0; i < uris.length && run === generation; i += CHUNK) {
        for (const uri of uris.slice(i, i + CHUNK)) {
          const file = normalize(uri.fsPath);
          if (isIndexed(relativeTo(folders, file))) into.add(file);
        }
        status.text = `$(sync~spin) Indexing Java files (${Math.min(i + CHUNK, uris.length)}/${uris.length})`;
        await yieldToHost();
      }
    } finally { status.dispose(); }
  }

  function ensure() {
    if (!building) {
      const run = generation;
      building = build(run, index).catch((error) => {
        if (run === generation) building = null; // try again on the next request
        throw error;
      });
    }
    return building;
  }

  function reset() {
    generation += 1;
    index = createPathIndex();
    building = null;
  }

  return {
    ensure,
    reset,
    get: name => index.get(name),
    size: () => index.size(),
    created(uri) {
      if (!building) return; // not built yet: the build will see the file
      const file = normalize(uri.fsPath);
      if (isIndexed(relativeTo(folderPaths(), file))) index.add(file);
    },
    deleted: uri => index.remove(uri.fsPath),
  };
}

// The text of a file that is open in the editor, saved or not.
function createOpenDocuments() {
  const ids = new WeakMap();
  let last = 0;
  return (path) => {
    const document = vscode.workspace.textDocuments.find(d => d.uri.scheme === 'file' && normalize(d.uri.fsPath) === path);
    if (!document) return null;
    if (!ids.has(document)) ids.set(document, last += 1);
    return { version: `${ids.get(document)}:${document.version}`, get text() { return document.getText(); } };
  };
}

// Settles when `promise` does, or rejects when the request is cancelled (the work goes on for later requests).
function cancellable(promise, token) {
  if (!token) return promise;
  if (token.isCancellationRequested) return Promise.reject(new Cancelled());
  return new Promise((resolve, reject) => {
    const listener = token.onCancellationRequested(() => reject(new Cancelled()));
    promise.then(
      (value) => { listener.dispose(); resolve(value); },
      (error) => { listener.dispose(); reject(error); },
    );
  });
}

function createProvider(indexer, cache) {
  return {
    async provideDefinition(document, position, token) {
      if (!vscode.workspace.getConfiguration('tagent.java.definition', document.uri).get('enabled', true)) return undefined;
      const current = normalize(document.uri.fsPath);
      const resolver = createResolver({
        // The index is built only when a name has to be looked up outside the current file.
        findTypes: async (name) => { await cancellable(indexer.ensure(), token); return indexer.get(name); },
        load: path => cache.load(path),
      });
      try {
        const found = await resolver.definition({ path: current, text: document.getText() }, document.offsetAt(position), { cancelled: () => Boolean(token && token.isCancellationRequested) });
        return found.map(spot => new vscode.Location(
          spot.path === current ? document.uri : vscode.Uri.file(spot.path),
          new vscode.Range(spot.start.line, spot.start.character, spot.end.line, spot.end.character),
        ));
      } catch (error) {
        if (!(error instanceof Cancelled)) console.error('T-Agent Java definition:', error);
        return undefined;
      }
    },
  };
}

function activate(context) {
  gitView.register(context, vscode); // git itself runs only when the view is opened
  const indexer = createIndexer();
  const cache = createFileCache({ openDocument: createOpenDocuments(), onMissing: path => indexer.deleted({ fsPath: path }) });
  const watcher = vscode.workspace.createFileSystemWatcher('**/*.java', false, true, false);
  watcher.onDidCreate(uri => indexer.created(uri));
  watcher.onDidDelete(uri => indexer.deleted(uri));
  context.subscriptions.push(
    watcher,
    vscode.languages.registerDefinitionProvider({ language: 'java', scheme: 'file' }, createProvider(indexer, cache)),
    vscode.workspace.onDidChangeWorkspaceFolders(() => indexer.reset()),
    // A renamed folder is one event: the watcher above does not name the files in it.
    vscode.workspace.onDidRenameFiles((event) => {
      const folder = event.files.some(({ newUri }) => { try { return fs.statSync(newUri.fsPath).isDirectory(); } catch { return false; } });
      if (folder) indexer.reset();
    }),
    vscode.commands.registerCommand('tagent.java.rebuildIndex', async () => {
      indexer.reset();
      cache.clear();
      await indexer.ensure();
      vscode.window.setStatusBarMessage(`Java index: ${indexer.size()} files`, 5000);
    }),
  );
}

function deactivate() {}

module.exports = { activate, deactivate };
