// The VS Code side of the Git view: the webview, the messages between it and git/repo.js, the diff documents, progress and notices.
// Only ref names and hashes that this side has listed are accepted from the webview.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { createGit } = require('./run');
const { createRepository, findRepositories, Refused, PAGE } = require('./repo');
const { createGraphLayout } = require('./graph');
const { pageHtml } = require('./html');

const VIEW = 'tagent.git.view';
const SCHEME = 'tagent-git';
const UNTRUSTED = 'The Git view is off in an untrusted workspace: Git can run programs that a repository configures. Trust the workspace to use it.';
const NO_REPO = 'No Git repository was found in the workspace folders or one level below them.';
const inside = (root, file) => file === root || file.startsWith(root + path.sep);

// The setting "git.path" is a path or a list of paths.
function gitPathOf(vscode) {
  const setting = vscode.workspace.getConfiguration('git').get('path');
  const list = (Array.isArray(setting) ? setting : [setting]).filter(item => typeof item === 'string' && item);
  return list.find(item => fs.existsSync(item)) || list[0] || 'git';
}

const emptyFilters = () => ({ text: '', regex: false, matchCase: false, branch: '', user: '', date: {}, path: '' });

function createController(vscode, context, post) {
  let repos = [];
  let repo = null;
  let state = null;
  let filters = emptyFilters();
  let layout = createGraphLayout();
  let loaded = 0;
  let more = false;
  let loading = false;
  let generation = 0;
  let selected = null; // { hash, parent, parents, files }
  let compare = null; // { ref, hash, files }
  let busy = false;
  const listed = new Set(); // hashes sent to the webview
  let watchers = [];
  let timer = null;
  let signature = '';
  let disposed = false;

  const trusted = () => vscode.workspace.isTrusted !== false;
  const run = () => createGit({ gitPath: gitPathOf(vscode) });
  const report = error => post({ type: 'error', message: error.message || String(error) });
  const allRefs = () => (state ? [...state.refs.local, ...state.refs.remote, ...state.refs.tags] : []);
  const findRef = name => allRefs().find(ref => ref.ref === name);
  const currentName = () => (state.head.branch || (state.head.hash ? state.head.hash.slice(0, 8) : 'HEAD'));

  function defaultRepository(list) {
    const active = vscode.window.activeTextEditor && vscode.window.activeTextEditor.document.uri;
    if (active && active.scheme === 'file') {
      let file = active.fsPath;
      try { file = fs.realpathSync(file); } catch { /* not saved yet */ }
      const owner = list.filter(root => inside(root, file)).sort((a, b) => b.length - a.length)[0];
      if (owner) return owner;
    }
    const saved = context.workspaceState && context.workspaceState.get('tagent.git.repository');
    return list.includes(saved) ? saved : list[0];
  }

  function stopWatching() {
    for (const watcher of watchers) watcher.close();
    watchers = [];
    if (timer) clearTimeout(timer);
    timer = null;
  }

  // HEAD, index and MERGE_HEAD live in the git directory, packed-refs and refs/** in the common one (they differ in a worktree).
  async function watch() {
    stopWatching();
    if (!repo || disposed) return;
    const { gitDir, commonDir } = await repo.gitDirs();
    const changed = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => { timer = null; if (!busy) refresh({ quiet: true }).catch(report); else changed(); }, 400);
    };
    const add = dir => {
      try {
        const watcher = fs.watch(dir, (event, name) => { if (!name || !String(name).endsWith('.lock')) changed(); });
        watcher.on('error', () => {});
        watchers.push(watcher);
      } catch { /* gone */ }
    };
    const walk = (dir, depth) => {
      add(dir);
      let entries = [];
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const entry of entries) if (entry.isDirectory() && depth < 6 && watchers.length < 300) walk(path.join(dir, entry.name), depth + 1);
    };
    add(gitDir);
    if (commonDir !== gitDir) add(commonDir);
    walk(path.join(commonDir, 'refs'), 0);
  }

  async function start() {
    const gen = generation += 1;
    if (!trusted()) { post({ type: 'empty', message: UNTRUSTED }); return; }
    const folders = (vscode.workspace.workspaceFolders || []).filter(f => f.uri.scheme === 'file').map(f => f.uri.fsPath);
    const git = run();
    repos = await findRepositories(git, folders);
    if (gen !== generation) return;
    if (!repos.length) { repo = null; state = null; stopWatching(); post({ type: 'empty', message: NO_REPO }); return; }
    const root = repo && repos.includes(repo.root) ? repo.root : defaultRepository(repos);
    await open(root);
  }

  async function open(root) {
    repo = createRepository(run(), root);
    filters = emptyFilters();
    selected = null;
    compare = null;
    signature = '';
    if (context.workspaceState) context.workspaceState.update('tagent.git.repository', root);
    await refresh();
    await watch();
  }

  function postState() {
    post({
      type: 'state', repos: repos.map(root => ({ root, name: path.basename(root) })), repo: repo.root, head: state.head, refs: state.refs,
      operation: state.operation, busy,
    });
  }

  // Reads the refs again; the log is read again when something in it changed (or when not quiet).
  async function refresh({ quiet = false } = {}) {
    if (!repo || !trusted()) { await start(); return; }
    const target = repo;
    const next = await target.state();
    if (target !== repo) return;
    state = next;
    const now = JSON.stringify([next.head, next.refs, next.operation]);
    const changed = now !== signature;
    signature = now;
    if (filters.branch && filters.branch !== 'HEAD' && !findRef(filters.branch)) filters.branch = '';
    postState();
    if (changed || !quiet) await loadLog({ keep: true });
    if (compare) await openCompare(compare.ref);
    if (changed && quiet) await watch(); // there may be new folders under refs/
  }

  // A fresh page of the log, or with `keep` as many commits as were loaded.
  async function loadLog({ keep = false, append = false } = {}) {
    if (!repo || !state) return;
    if (append && (loading || !more)) return;
    const gen = append ? generation : generation += 1;
    loading = true;
    try {
      const limit = keep && !append ? Math.max(PAGE, loaded) : PAGE;
      const headHash = state.head.hash;
      let result;
      try {
        result = await repo.log(filters, { skip: append ? loaded : 0, limit, headHash });
      } catch (error) {
        if (gen !== generation) return;
        more = false;
        post({ type: 'log', append: false, rows: [], more: false, graph: false, graphWidth: 0, filters, message: error.message });
        return;
      }
      const inHead = await repo.headSet(headHash);
      if (gen !== generation) return;
      if (!append) { layout = createGraphLayout(); loaded = 0; }
      const rows = result.commits.map((commit) => {
        listed.add(commit.hash);
        const drawn = result.contiguous ? layout.add(commit) : { column: 0, color: 0, top: [], bottom: [] };
        return {
          hash: commit.hash, subject: commit.subject, author: commit.author, time: commit.time, merge: commit.parents.length > 1,
          own: Boolean(state.email) && commit.email.toLowerCase() === state.email.toLowerCase(), head: inHead.has(commit.hash), graph: drawn,
        };
      });
      loaded += rows.length;
      more = result.more;
      post({ type: 'log', append, rows, more, graph: result.contiguous, graphWidth: result.contiguous ? layout.width() : 1, filters });
    } finally { if (gen === generation) loading = false; }
  }

  async function select(hash, parentIndex = 0) {
    if (!listed.has(hash)) return;
    const commit = await repo.commit(hash);
    const index = commit.parents[parentIndex] ? parentIndex : 0;
    const parent = commit.parents[index] || null;
    const files = await repo.commitFiles(hash, parent);
    selected = { hash, parent, files };
    post({ type: 'details', commit, parentIndex: index, files });
  }

  async function openCompare(name) {
    const ref = findRef(name);
    if (!ref) { compare = null; post({ type: 'compare', closed: true }); return; }
    const result = await repo.compareFiles(ref.ref);
    compare = { ref: ref.ref, hash: result.hash, files: result.files };
    post({ type: 'compare', ref: ref.name, current: currentName(), files: result.files });
  }

  // A document of one side of a diff; "" is the empty side.
  function revision(hash, file) {
    const query = JSON.stringify({ repo: repo.root, hash, path: file });
    return vscode.Uri.file(path.join(repo.root, file)).with({ scheme: SCHEME, query });
  }

  async function showDiff(left, right, title) {
    await vscode.commands.executeCommand('vscode.diff', left, right, title, { preview: true });
  }

  async function openDiff(file) {
    const entry = selected && selected.files.find(item => item.path === file);
    if (!entry) return;
    const before = entry.status === 'A' || !selected.parent ? revision('', entry.path) : revision(selected.parent, entry.oldPath);
    const after = entry.status === 'D' ? revision('', entry.path) : revision(selected.hash, entry.path);
    await showDiff(before, after, `${path.basename(entry.path)} (${selected.hash.slice(0, 8)})`);
  }

  async function openCompareDiff(file) {
    const entry = compare && compare.files.find(item => item.path === file);
    if (!entry) return;
    const ref = findRef(compare.ref);
    const left = entry.status === 'A' ? revision('', entry.path) : revision(compare.hash, entry.oldPath);
    const right = entry.status === 'D' ? revision('', entry.path) : vscode.Uri.file(path.join(repo.root, entry.path));
    await showDiff(left, right, `${path.basename(entry.path)} (${ref ? ref.name : compare.ref} \u2194 ${currentName()})`);
  }

  // One write at a time, with a progress notice; everything is read again afterwards.
  async function write(title, work) {
    if (busy) { vscode.window.showWarningMessage('Another Git operation is still running.'); return; }
    busy = true;
    post({ type: 'busy', busy });
    let after = null;
    try {
      after = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title }, work);
    } catch (error) {
      vscode.window.showErrorMessage(`${title} failed: ${error.message}`);
    } finally {
      busy = false;
      post({ type: 'busy', busy });
    }
    await refresh().catch(report);
    if (after) await after(); // questions are asked outside the progress notice
  }

  const notBusyOperation = () => {
    if (state.operation) { vscode.window.showWarningMessage(`A ${state.operation} is in progress. Finish or abort it first.`); return false; }
    return true;
  };

  async function mergeOutcome(result, what) {
    if (result.ok) {
      vscode.window.showInformationMessage(result.changed ? `${what} is done.` : `${what}: already up to date.`);
      return;
    }
    const answer = await vscode.window.showErrorMessage(`${what} has conflicts in: ${result.conflicts.join(', ')}`, 'Open Source Control', 'Abort Merge');
    if (answer === 'Open Source Control') await vscode.commands.executeCommand('workbench.view.scm');
    else if (answer === 'Abort Merge') await write('Abort merge', async () => { await repo.abortMerge(); });
  }

  async function checkout(kind, ref, note) {
    if (!notBusyOperation()) return;
    const title = `Checkout ${ref.name}`;
    const done = () => {
      const detached = kind === 'tag' ? ' HEAD is now detached.' : '';
      vscode.window.showInformationMessage(note || `Checked out ${ref.name}.${detached}`);
    };
    await write(title, async () => {
      try {
        await repo.checkout(kind, ref);
      } catch (error) {
        if (!repo.refusedByChanges(error)) throw error;
        return async () => {
          const answer = await vscode.window.showWarningMessage(`Local changes would be overwritten by the checkout of ${ref.name}.`, 'Stash and Checkout');
          if (answer !== 'Stash and Checkout') return;
          await write(title, async () => {
            const result = await repo.stashAndCheckout(kind, ref);
            return async () => {
              if (result.popped) done();
              else vscode.window.showWarningMessage(`Checked out ${ref.name}, but putting your changes back had conflicts. They are kept in the stash (git stash list).`);
            };
          });
        };
      }
      return async () => done();
    });
  }

  async function checkoutRef(ref) {
    if (ref.ref.startsWith('refs/heads/')) return checkout('local', ref);
    if (ref.ref.startsWith('refs/tags/')) return checkout('tag', ref);
    const existing = state.refs.local.find(item => item.name === ref.branch);
    if (existing) return checkout('local', existing, `Checked out ${existing.name}. A local branch of that name already exists, so it was not moved to ${ref.name}.`);
    return checkout('track', ref, `Checked out ${ref.branch}, which tracks ${ref.name}.`);
  }

  async function update(name) {
    const branch = name ? state.refs.local.find(item => item.ref === name) : state.refs.local.find(item => item.name === state.head.branch);
    if (!branch) { vscode.window.showWarningMessage('Update needs a local branch: HEAD is detached or the repository has no commits.'); return; }
    if (!branch.upstream || branch.gone) {
      vscode.window.showWarningMessage(branch.gone ? `The upstream of ${branch.name} no longer exists.` : `${branch.name} has no upstream branch, so there is nothing to update from.`);
      return;
    }
    if (branch.name === state.head.branch) {
      if (!notBusyOperation()) return;
      await write(`Update ${branch.name}`, async () => {
        const result = await repo.updateCurrent(branch);
        return () => mergeOutcome(result, `Update of ${branch.name}`);
      });
      return;
    }
    await write(`Update ${branch.name}`, async () => {
      await repo.updateOther(branch);
      return async () => vscode.window.showInformationMessage(`${branch.name} is up to date with its upstream.`);
    });
  }

  async function pull(ref) {
    if (!state.head.branch) { vscode.window.showWarningMessage('HEAD is detached: check out a branch before pulling into it.'); return; }
    if (!notBusyOperation()) return;
    await write(`Pull ${ref.name} into ${state.head.branch}`, async () => {
      const result = await repo.pullInto(ref);
      return () => mergeOutcome(result, `Merge of ${ref.name} into ${state.head.branch}`);
    });
  }

  async function action(name, refName) {
    const ref = findRef(refName);
    if (!ref) return;
    if (name === 'checkout') await checkoutRef(ref);
    else if (name === 'update' && ref.ref.startsWith('refs/heads/')) await update(ref.ref);
    else if (name === 'pull' && ref.ref.startsWith('refs/remotes/')) await pull(ref);
    else if (name === 'compare') await openCompare(ref.ref);
  }

  async function setFilters(next) {
    const branch = next.branch === 'HEAD' || findRef(next.branch) ? next.branch : '';
    const date = next.date || {};
    filters = {
      text: String(next.text || ''), regex: Boolean(next.regex), matchCase: Boolean(next.matchCase), branch,
      user: String(next.user || ''), date: { preset: String(date.preset || ''), since: String(date.since || ''), until: String(date.until || '') },
      path: String(next.path || ''),
    };
    loaded = 0;
    await loadLog();
  }

  async function handle(message) {
    if (!message || typeof message !== 'object') return;
    try {
      if (message.type === 'ready') { signature = ''; if (repo && state && trusted()) await refresh(); else await start(); return; }
      if (!repo || !state || !trusted()) return;
      if (message.type === 'filters') await setFilters(message.filters || {});
      else if (message.type === 'more') await loadLog({ append: true });
      else if (message.type === 'users') post({ type: 'users', users: await repo.users() });
      else if (message.type === 'select') await select(message.hash, message.parentIndex | 0);
      else if (message.type === 'openDiff') await openDiff(message.path);
      else if (message.type === 'compareOpen') await openCompareDiff(message.path);
      else if (message.type === 'closeCompare') { compare = null; post({ type: 'compare', closed: true }); }
      else if (message.type === 'action') await action(message.name, message.ref);
      else if (message.type === 'update') await update(message.ref || null);
      else if (message.type === 'refresh') await refresh();
      else if (message.type === 'fetchAll') await write('Fetch all remotes', async () => { await repo.fetchAll(); });
      else if (message.type === 'openScm') await vscode.commands.executeCommand('workbench.view.scm');
      else if (message.type === 'abortMerge') await write('Abort merge', async () => { await repo.abortMerge(); });
      else if (message.type === 'repository' && repos.includes(message.root)) { loaded = 0; await open(message.root); }
    } catch (error) {
      if (!(error instanceof Refused)) console.error('T-Agent Git:', error);
      report(error);
    }
  }

  return {
    handle,
    saved: () => (compare && !busy ? openCompare(compare.ref).catch(report) : undefined),
    restart: () => { repo = null; return start().catch(report); },
    dispose: () => { disposed = true; stopWatching(); },
  };
}

// The text of one side of a diff. The repository must be a real directory and the commit a full hash.
function createContentProvider(vscode) {
  return {
    async provideTextDocumentContent(uri) {
      if (vscode.workspace.isTrusted === false) return '';
      let query;
      try { query = JSON.parse(uri.query); } catch { return ''; }
      if (!query.hash) return '';
      try { return await createRepository(createGit({ gitPath: gitPathOf(vscode) }), query.repo).fileAt(query.hash, query.path); } catch { return ''; }
    },
  };
}

function register(context, vscode) {
  let controller = null;
  const provider = {
    resolveWebviewView(view) {
      const media = vscode.Uri.file(path.join(context.extensionPath, 'media'));
      view.webview.options = { enableScripts: true, localResourceRoots: [media] };
      const current = createController(vscode, context, message => view.webview.postMessage(message));
      if (controller) controller.dispose();
      controller = current;
      view.webview.onDidReceiveMessage(message => current.handle(message));
      view.onDidDispose(() => { current.dispose(); if (controller === current) controller = null; });
      const asset = name => view.webview.asWebviewUri(vscode.Uri.file(path.join(context.extensionPath, 'media', name))).toString();
      view.webview.html = pageHtml({ cspSource: view.webview.cspSource, script: asset('git.js'), style: asset('git.css') });
    },
  };
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(VIEW, provider, { webviewOptions: { retainContextWhenHidden: true } }),
    vscode.workspace.registerTextDocumentContentProvider(SCHEME, createContentProvider(vscode)),
    vscode.commands.registerCommand('tagent.git.show', () => vscode.commands.executeCommand(`${VIEW}.focus`)),
    vscode.workspace.onDidSaveTextDocument(() => { if (controller) controller.saved(); }),
    vscode.workspace.onDidChangeWorkspaceFolders(() => { if (controller) controller.restart(); }),
    { dispose: () => { if (controller) controller.dispose(); } },
  );
  if (vscode.workspace.onDidGrantWorkspaceTrust) {
    context.subscriptions.push(vscode.workspace.onDidGrantWorkspaceTrust(() => { if (controller) controller.restart(); }));
  }
}

module.exports = { register, createController, createContentProvider, VIEW, SCHEME };
