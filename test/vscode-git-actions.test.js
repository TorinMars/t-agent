// The T-Agent Git view's controller (plugins/vscode/t-agent-vscode/git/view.js) against real temporary repositories with a local bare "remote",
// and a fake `vscode` module. No real VS Code, no network, and none of this computer's git configuration.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const EXTENSION = path.join(__dirname, '..', 'plugins', 'vscode', 't-agent-vscode');
const { createController, createContentProvider, register } = require(path.join(EXTENSION, 'git', 'view.js'));

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tvgit-')));
const globalConfig = path.join(tmp, 'gitconfig');
fs.writeFileSync(globalConfig, '[user]\n\tname = Ana Smith\n\temail = ana@example.test\n[init]\n\tdefaultBranch = main\n[commit]\n\tgpgsign = false\n');
Object.assign(process.env, { HOME: tmp, GIT_CONFIG_GLOBAL: globalConfig, GIT_CONFIG_NOSYSTEM: '1' });
const controllers = [];
test.after(() => { controllers.forEach(c => c.dispose()); fs.rmSync(tmp, { recursive: true, force: true }); });

let count = 0;
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const write = (dir, file, text) => { fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true }); fs.writeFileSync(path.join(dir, file), text); };
const commit = (dir, message, files = {}) => {
  for (const [file, text] of Object.entries(files)) write(dir, file, text);
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '--allow-empty', '-m', message);
  return git(dir, 'rev-parse', 'HEAD');
};
const read = (dir, file) => fs.readFileSync(path.join(dir, file), 'utf8');

// A bare remote, a clone ("mine", the workspace) and a second clone that pushes changes to the remote.
function world({ name = 'mine' } = {}) {
  const base = path.join(tmp, `w${count += 1}`);
  const remote = path.join(base, 'remote.git');
  const other = path.join(base, 'other');
  const mine = path.join(base, name);
  fs.mkdirSync(remote, { recursive: true });
  git(remote, 'init', '-q', '--bare');
  git(base, 'clone', '-q', remote, other);
  commit(other, 'first', { 'a.txt': 'one\n', 'dir/b file.txt': 'two\n' });
  git(other, 'push', '-q', '-u', 'origin', 'HEAD:main');
  git(base, 'clone', '-q', remote, mine);
  return { base, remote, other, mine };
}
const push = (w, message, files, branch = 'main') => { const hash = commit(w.other, message, files); git(w.other, 'push', '-q', 'origin', `HEAD:${branch}`); return hash; };

function fakeVscode(folders, { trusted = true, answers = [] } = {}) {
  const log = { info: [], warn: [], error: [], commands: [], progress: [] };
  const uri = (fsPath, extra = {}) => ({ scheme: 'file', fsPath, query: '', ...extra, with(change) { return uri(fsPath, { ...extra, ...change }); } });
  const say = kind => async (message, ...items) => { log[kind].push(message); const answer = items.length ? answers.shift() : undefined; return items.includes(answer) ? answer : undefined; };
  const vscode = {
    ProgressLocation: { Notification: 15 },
    Uri: { file: fsPath => uri(fsPath) },
    window: {
      activeTextEditor: undefined, showInformationMessage: say('info'), showWarningMessage: say('warn'), showErrorMessage: say('error'),
      withProgress: async (options, work) => { log.progress.push(options.title); return work(); },
    },
    commands: { executeCommand: async (...args) => { log.commands.push(args); } },
    workspace: { isTrusted: trusted, workspaceFolders: folders.map(f => ({ uri: uri(f) })), getConfiguration: () => ({ get: () => undefined }) },
  };
  return { vscode, log, answers };
}

async function open(folders, options) {
  const fake = fakeVscode(folders, options);
  const posts = [];
  const controller = createController(fake.vscode, {}, message => posts.push(message));
  controllers.push(controller);
  await controller.handle({ type: 'ready' });
  const last = type => [...posts].reverse().find(m => m.type === type);
  const state = () => last('state');
  const subjects = () => last('log').rows.map(r => r.subject);
  const send = message => controller.handle(message);
  return { ...fake, controller, posts, last, state, subjects, send };
}
const errorsOf = view => [...view.log.error, ...view.posts.filter(m => m.type === 'error').map(m => m.message)];

test('state and log: branches with incoming and outgoing counts, own commits, commits of HEAD, ref labels data', async () => {
  const w = world();
  git(w.mine, 'checkout', '-q', '-b', 'topic', '--track', 'origin/main');
  commit(w.mine, 'local work', { 'c.txt': 'c\n' });
  push(w, 'remote work', { 'd.txt': 'd\n' });
  git(w.mine, 'fetch', '-q');
  const view = await open([w.mine]);
  const { refs, head } = view.state();
  assert.equal(head.branch, 'topic');
  assert.deepEqual(refs.local.map(r => [r.name, r.ahead, r.behind]), [['main', 0, 1], ['topic', 1, 1]]);
  assert.deepEqual(refs.remote.map(r => r.name), ['origin/main']);
  const rows = view.last('log').rows;
  assert.deepEqual(rows.map(r => r.subject).sort(), ['first', 'local work', 'remote work']);
  assert.equal(rows.find(r => r.subject === 'remote work').head, false);
  assert.equal(rows.find(r => r.subject === 'local work').head, true);
  assert.ok(rows.every(r => r.own));
});

test('filters are done by git: text, regex, match case, hash, branch, user, date and path', async () => {
  const w = world();
  const fix = commit(w.mine, 'Fix the [login] page', { 'web/login.js': '1\n' });
  git(w.mine, '-c', 'user.name=Bo Li', '-c', 'user.email=bo@example.test', 'commit', '-q', '--allow-empty', '-m', 'docs from Bo');
  git(w.mine, 'branch', 'old', 'origin/main');
  const view = await open([w.mine]);
  const filter = patch => view.send({ type: 'filters', filters: { text: '', regex: false, matchCase: false, branch: '', user: '', date: {}, path: '', ...patch } });

  await filter({ text: '[login]' });
  assert.deepEqual(view.subjects(), ['Fix the [login] page'], 'fixed text, not a pattern');
  assert.equal(view.last('log').graph, false);
  await filter({ text: 'fix the', matchCase: true });
  assert.deepEqual(view.subjects(), []);
  await filter({ text: '^docs .*Bo$', regex: true });
  assert.deepEqual(view.subjects(), ['docs from Bo']);
  await filter({ text: fix.slice(0, 8) });
  assert.deepEqual(view.subjects(), ['Fix the [login] page']);
  await filter({ branch: 'refs/heads/old' });
  assert.deepEqual(view.subjects(), ['first']);
  assert.equal(view.last('log').graph, true);
  await filter({ branch: '--output=/tmp/nope' });
  assert.equal(view.last('log').filters.branch, '', 'only a listed ref is taken');
  await filter({ user: 'bo@example.test', text: 'docs' });
  assert.deepEqual(view.subjects(), ['docs from Bo']);
  await view.send({ type: 'users' });
  assert.deepEqual(view.last('users').users.map(u => u.name), ['Ana Smith', 'Bo Li']);
  await filter({ date: { since: '2001-01-01', until: '2001-01-02' } });
  assert.deepEqual(view.subjects(), []);
  await filter({ date: { preset: '24h' } });
  assert.equal(view.subjects().length, 3);
  await filter({ path: 'web' });
  assert.deepEqual(view.subjects(), ['Fix the [login] page']);
  assert.equal(view.last('log').graph, true);
});

test('more than one page is loaded on request and the graph goes on', async () => {
  const w = world();
  let parent = git(w.mine, 'rev-parse', 'HEAD');
  const script = [];
  for (let i = 0; i < 520; i += 1) script.push(`commit refs/heads/main\ncommitter Ana Smith <ana@example.test> ${1700000000 + i} +0000\ndata ${`c${i}`.length}\nc${i}\n${i ? '' : `from ${parent}\n`}`);
  execFileSync('git', ['fast-import', '--quiet', '--force'], { cwd: w.mine, input: script.join('') });
  git(w.mine, 'reset', '-q', '--hard');
  const view = await open([w.mine]);
  assert.equal(view.last('log').rows.length, 500);
  assert.equal(view.last('log').more, true);
  await view.send({ type: 'more' });
  const page = view.last('log');
  assert.equal(page.append, true);
  assert.equal(page.more, false);
  assert.equal(page.rows.length, 21);
});

test('a commit: details, changed files with a rename, the diff against its parent and the other parent of a merge', async () => {
  const w = world();
  git(w.mine, 'checkout', '-q', '-b', 'side');
  commit(w.mine, 'side work', { 'side.txt': 's\n' });
  git(w.mine, 'checkout', '-q', 'main');
  git(w.mine, 'mv', 'dir/b file.txt', 'dir/\u00fcbung.txt');
  write(w.mine, 'a.txt', 'one changed\n');
  const moved = commit(w.mine, 'rename\n\nwith a body');
  git(w.mine, 'merge', '-q', '--no-edit', 'side');
  const view = await open([w.mine]);
  await view.send({ type: 'select', hash: moved });
  const details = view.last('details');
  assert.equal(details.commit.body, 'with a body');
  assert.deepEqual(details.commit.branches, ['main']);
  assert.deepEqual(details.files.map(f => [f.status, f.path]).sort(), [['M', 'a.txt'], ['R', 'dir/\u00fcbung.txt']]);
  await view.send({ type: 'openDiff', path: 'dir/\u00fcbung.txt' });
  const [command, left, right] = view.log.commands.at(-1);
  assert.equal(command, 'vscode.diff');
  const provider = createContentProvider(view.vscode);
  assert.equal(await provider.provideTextDocumentContent(left), 'two\n');
  assert.equal(JSON.parse(left.query).path, 'dir/b file.txt');
  assert.equal(await provider.provideTextDocumentContent(right), 'two\n');
  assert.equal(await provider.provideTextDocumentContent({ query: JSON.stringify({ repo: w.mine, hash: '--all', path: 'a.txt' }) }), '');

  const merge = view.last('log').rows.find(r => r.merge).hash;
  await view.send({ type: 'select', hash: merge });
  assert.deepEqual(view.last('details').files.map(f => f.path), ['side.txt'], 'against the first parent');
  await view.send({ type: 'select', hash: merge, parentIndex: 1 });
  assert.equal(view.last('details').files.length, 2);
  const before = view.posts.length;
  await view.send({ type: 'select', hash: 'f'.repeat(40) });
  assert.equal(view.posts.length, before, 'a hash that was not listed is ignored');
});

test('checkout: a local branch, a remote branch (tracking, and an existing local one is not moved), a tag', async () => {
  const w = world();
  push(w, 'on feature', { 'f.txt': 'f\n' }, 'feature');
  git(w.mine, 'fetch', '-q');
  git(w.mine, 'tag', 'v1');
  const view = await open([w.mine]);
  await view.send({ type: 'action', name: 'checkout', ref: 'refs/remotes/origin/feature' });
  assert.equal(git(w.mine, 'symbolic-ref', '--short', 'HEAD'), 'feature');
  assert.equal(git(w.mine, 'rev-parse', '--abbrev-ref', 'feature@{u}'), 'origin/feature');
  await view.send({ type: 'action', name: 'checkout', ref: 'refs/heads/main' });
  assert.equal(git(w.mine, 'symbolic-ref', '--short', 'HEAD'), 'main');
  const at = git(w.mine, 'rev-parse', 'main');
  await view.send({ type: 'action', name: 'checkout', ref: 'refs/remotes/origin/main' });
  assert.equal(git(w.mine, 'rev-parse', 'main'), at);
  assert.match(view.log.info.at(-1), /already exists, so it was not moved/);
  await view.send({ type: 'action', name: 'checkout', ref: 'refs/tags/v1' });
  assert.match(view.log.info.at(-1), /detached/);
  assert.equal(view.state().head.detached, true);
  await view.send({ type: 'update' });
  assert.match(view.log.warn.at(-1), /detached/);
  assert.deepEqual(errorsOf(view), []);
});

function divergedForCheckout() {
  const w = world();
  git(w.mine, 'checkout', '-q', '-b', 'other');
  commit(w.mine, 'other content', { 'a.txt': 'other\n' });
  git(w.mine, 'checkout', '-q', 'main');
  return w;
}

test('checkout refused by local changes: nothing happens unless "Stash and Checkout" is chosen', async () => {
  const w = divergedForCheckout();
  write(w.mine, 'a.txt', 'dirty\n');
  const view = await open([w.mine]);
  await view.send({ type: 'action', name: 'checkout', ref: 'refs/heads/other' });
  assert.match(view.log.warn[0], /would be overwritten/);
  assert.equal(git(w.mine, 'symbolic-ref', '--short', 'HEAD'), 'main');
  assert.equal(git(w.mine, 'stash', 'list'), '');
  assert.equal(read(w.mine, 'a.txt'), 'dirty\n');
});

test('Stash and Checkout puts the changes back, untracked files included', async () => {
  const w = world();
  const lines = first => [first, ...'bcdefghij', ''].join('\n');
  commit(w.mine, 'ten lines', { 'long.txt': lines('a') });
  git(w.mine, 'checkout', '-q', '-b', 'other');
  commit(w.mine, 'first line', { 'long.txt': lines('A') });
  git(w.mine, 'checkout', '-q', 'main');
  write(w.mine, 'long.txt', lines('a').replace('j', 'J'));
  write(w.mine, 'untracked.txt', 'u\n');
  const view = await open([w.mine], { answers: ['Stash and Checkout'] });
  await view.send({ type: 'action', name: 'checkout', ref: 'refs/heads/other' });
  assert.equal(git(w.mine, 'symbolic-ref', '--short', 'HEAD'), 'other');
  assert.equal(read(w.mine, 'long.txt'), lines('A').replace('j', 'J'));
  assert.equal(read(w.mine, 'untracked.txt'), 'u\n');
  assert.equal(git(w.mine, 'stash', 'list'), '');
  assert.deepEqual(errorsOf(view), []);
});

test('Stash and Checkout keeps the stash when putting the changes back conflicts', async () => {
  const w = divergedForCheckout();
  write(w.mine, 'a.txt', 'dirty\n');
  const view = await open([w.mine], { answers: ['Stash and Checkout'] });
  await view.send({ type: 'action', name: 'checkout', ref: 'refs/heads/other' });
  assert.equal(git(w.mine, 'symbolic-ref', '--short', 'HEAD'), 'other');
  assert.match(view.log.warn.at(-1), /kept in the stash/);
  assert.notEqual(git(w.mine, 'stash', 'list'), '');
});

test('Update: the current branch merges its upstream, another branch is only fast-forwarded', async () => {
  const w = world();
  git(w.mine, 'branch', 'behind', 'origin/main');
  git(w.mine, 'branch', '--set-upstream-to=origin/main', 'behind');
  git(w.mine, 'checkout', '-q', '-b', 'work', '--track', 'origin/main');
  commit(w.mine, 'mine', { 'mine.txt': 'm\n' });
  const tip = push(w, 'theirs', { 'theirs.txt': 't\n' });
  const view = await open([w.mine]);

  await view.send({ type: 'action', name: 'update', ref: 'refs/heads/behind' });
  assert.equal(git(w.mine, 'rev-parse', 'behind'), tip);
  await view.send({ type: 'update', ref: null });
  assert.equal(read(w.mine, 'theirs.txt'), 't\n');
  assert.equal(git(w.mine, 'log', '-1', '--format=%p').split(' ').length, 2, 'a merge commit');
  assert.match(view.log.info.at(-1), /Update of work is done/);
  assert.match(git(w.mine, 'log', '-1', '--format=%s'), /^Merge remote-tracking branch 'origin\/main'/);

  git(w.mine, 'checkout', '-q', 'behind');
  commit(w.mine, 'ahead of upstream', { 'x.txt': 'x\n' });
  git(w.mine, 'checkout', '-q', 'work');
  push(w, 'more', { 'more.txt': 'm\n' });
  const before = git(w.mine, 'rev-parse', 'behind');
  await view.send({ type: 'action', name: 'update', ref: 'refs/heads/behind' });
  assert.match(view.log.error.at(-1), /fast-forward is not possible/);
  assert.equal(git(w.mine, 'rev-parse', 'behind'), before);
  git(w.mine, 'branch', 'alone');
  await view.send({ type: 'refresh' });
  await view.send({ type: 'update', ref: 'refs/heads/alone' });
  assert.match(view.log.warn.at(-1), /no upstream/);
});

test('Pull into Current merges a remote branch; a conflict is left, listed, and can be aborted', async () => {
  const w = world();
  push(w, 'feature', { 'feature.txt': 'f\n' }, 'feature');
  git(w.mine, 'fetch', '-q');
  push(w, 'feature again', { 'feature2.txt': 'f\n' }, 'feature');
  const view = await open([w.mine]);
  await view.send({ type: 'action', name: 'pull', ref: 'refs/remotes/origin/feature' });
  assert.equal(read(w.mine, 'feature2.txt'), 'f\n', 'fetched, then merged');
  assert.doesNotMatch(git(w.mine, 'log', '--format=%s'), /refs\/remotes/);
  assert.match(view.log.info.at(-1), /Merge of origin\/feature into main is done/);
  await view.send({ type: 'action', name: 'pull', ref: 'refs/remotes/origin/feature' });
  assert.match(view.log.info.at(-1), /already up to date/);

  git(w.other, 'checkout', '-q', '-b', 'clash', 'HEAD~2');
  push(w, 'clash', { 'a.txt': 'theirs\n' }, 'clash');
  git(w.mine, 'fetch', '-q');
  commit(w.mine, 'ours', { 'a.txt': 'ours\n' });
  await view.send({ type: 'refresh' });
  view.answers.push('Open Source Control');
  await view.send({ type: 'action', name: 'pull', ref: 'refs/remotes/origin/clash' });
  assert.match(view.log.error.at(-1), /conflicts in: a\.txt/);
  assert.deepEqual(view.log.commands.at(-1), ['workbench.view.scm']);
  assert.equal(view.state().operation, 'merge');
  await view.send({ type: 'action', name: 'checkout', ref: 'refs/remotes/origin/feature' });
  assert.match(view.log.warn.at(-1), /merge is in progress/);
  await view.send({ type: 'abortMerge' });
  assert.equal(view.state().operation, null);
  assert.equal(read(w.mine, 'a.txt'), 'ours\n');

  view.answers.push('Abort Merge');
  await view.send({ type: 'action', name: 'pull', ref: 'refs/remotes/origin/clash' });
  assert.equal(view.state().operation, null);
  assert.equal(read(w.mine, 'a.txt'), 'ours\n');
});

test('Compare with Current: the working tree against the selected branch, with empty sides for added and deleted files', async () => {
  const w = world();
  git(w.mine, 'branch', 'base');
  commit(w.mine, 'change', { 'added.txt': 'new\n' });
  git(w.mine, 'rm', '-q', 'dir/b file.txt');
  git(w.mine, 'commit', '-q', '-m', 'delete');
  write(w.mine, 'a.txt', 'uncommitted\n');
  write(w.mine, 'untracked.txt', 'u\n');
  const view = await open([w.mine]);
  await view.send({ type: 'action', name: 'compare', ref: 'refs/heads/base' });
  const compare = view.last('compare');
  assert.deepEqual([compare.ref, compare.current], ['base', 'main']);
  assert.deepEqual(compare.files.map(f => [f.status, f.path]), [['M', 'a.txt'], ['A', 'added.txt'], ['D', 'dir/b file.txt'], ['A', 'untracked.txt']]);

  const provider = createContentProvider(view.vscode);
  await view.send({ type: 'compareOpen', path: 'a.txt' });
  let [, left, right, title] = view.log.commands.at(-1);
  assert.equal(await provider.provideTextDocumentContent(left), 'one\n', 'left: the selected branch');
  assert.deepEqual([right.scheme, right.fsPath], ['file', path.join(w.mine, 'a.txt')], 'right: the real file');
  assert.match(title, /base \u2194 main/);
  await view.send({ type: 'compareOpen', path: 'added.txt' });
  [, left] = view.log.commands.at(-1);
  assert.equal(await provider.provideTextDocumentContent(left), '');
  await view.send({ type: 'compareOpen', path: 'dir/b file.txt' });
  [, left, right] = view.log.commands.at(-1);
  assert.equal(await provider.provideTextDocumentContent(left), 'two\n');
  assert.equal(await provider.provideTextDocumentContent(right), '');
  await view.send({ type: 'closeCompare' });
  assert.equal(view.last('compare').closed, true);
});

test('Fetch all brings remote commits; a change made outside is picked up by the watcher', async () => {
  const w = world();
  const view = await open([w.mine]);
  push(w, 'later', { 'l.txt': 'l\n' });
  await view.send({ type: 'fetchAll' });
  assert.equal(view.state().refs.local[0].behind, 1);
  git(w.mine, 'branch', 'from-outside');
  const end = Date.now() + 8000;
  while (!view.state().refs.local.some(r => r.name === 'from-outside') && Date.now() < end) await new Promise(resolve => setTimeout(resolve, 100));
  assert.ok(view.state().refs.local.some(r => r.name === 'from-outside'));
});

test('a remote that cannot be read ends with a message', async () => {
  const w = world();
  git(w.mine, 'remote', 'set-url', 'origin', path.join(w.base, 'gone.git'));
  const view = await open([w.mine]);
  await view.send({ type: 'fetchAll' });
  assert.match(view.log.error.at(-1), /Fetch all remotes failed:[\s\S]*gone\.git/);
});

test('repositories: folders one level below, worktrees, detached and empty repositories, none, and an untrusted workspace', async () => {
  const w = world({ name: 'mine space \u00e9' });
  const tree = path.join(w.base, 'wt');
  git(w.mine, 'worktree', 'add', '-q', tree, '-b', 'wt-branch');
  const view = await open([w.base]);
  assert.deepEqual(view.state().repos.map(r => r.name).sort(), ['mine space \u00e9', 'other', 'wt']);
  await view.send({ type: 'repository', root: tree });
  assert.equal(view.state().head.branch, 'wt-branch');
  assert.equal(view.last('log').rows.length, 1);
  git(w.mine, 'worktree', 'add', '-q', '--detach', path.join(w.base, 'det'));
  const detached = await open([path.join(w.base, 'det')]);
  assert.equal(detached.state().head.detached, true);

  const fresh = path.join(tmp, 'fresh');
  fs.mkdirSync(fresh);
  git(fresh, 'init', '-q');
  const none = await open([fresh]);
  assert.equal(none.state().head.empty, true);
  assert.deepEqual(none.last('log').rows, []);

  const plain = path.join(tmp, 'plain');
  fs.mkdirSync(plain);
  assert.match((await open([plain])).last('empty').message, /No Git repository/);

  const untrusted = await open([w.mine], { trusted: false });
  assert.match(untrusted.last('empty').message, /untrusted workspace/);
  assert.equal(untrusted.state(), undefined);
});

test('register: the view provider, the diff documents and the command; the page names only local files', async () => {
  const made = {};
  const disposable = { dispose() {} };
  const vscode = {
    Uri: { file: fsPath => ({ fsPath }) },
    window: { registerWebviewViewProvider: (id, provider, options) => { Object.assign(made, { id, provider, options }); return disposable; } },
    workspace: {
      registerTextDocumentContentProvider: scheme => { made.scheme = scheme; return disposable; },
      onDidSaveTextDocument: () => disposable, onDidChangeWorkspaceFolders: () => disposable,
    },
    commands: { registerCommand: (name, run) => { made.command = [name, run]; return disposable; }, executeCommand: async name => { made.ran = name; } },
  };
  register({ subscriptions: [], extensionPath: EXTENSION }, vscode);
  assert.equal(made.id, 'tagent.git.view');
  assert.equal(made.scheme, 'tagent-git');
  await made.command[1]();
  assert.equal(made.ran, 'tagent.git.view.focus');
  const view = { webview: { cspSource: 'x:', asWebviewUri: u => `x://${u.fsPath}`, onDidReceiveMessage: () => disposable, postMessage() {} }, onDidDispose: () => disposable };
  made.provider.resolveWebviewView(view);
  assert.equal(view.webview.options.enableScripts, true);
  assert.match(view.webview.html, /media\/git\.js/);
});
