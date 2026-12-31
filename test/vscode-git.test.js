// The T-Agent Git view of plugins/vscode/t-agent-vscode: the parsers of git's output, the layout of the commit graph, the page it serves and
// what package.json contributes. test/vscode-git-actions.test.js runs the actions against real repositories.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const EXTENSION = path.join(__dirname, '..', 'plugins', 'vscode', 't-agent-vscode');
const { parseRefs, parseLog, parseNameStatus } = require(path.join(EXTENSION, 'git', 'parse.js'));
const { createGraphLayout } = require(path.join(EXTENSION, 'git', 'graph.js'));
const { pageHtml } = require(path.join(EXTENSION, 'git', 'html.js'));
const { clean } = require(path.join(EXTENSION, 'git', 'run.js'));

const ref = (...fields) => fields.concat(Array(8 - fields.length).fill('')).join('\0');

test('refs: local branches with their counts, remote branches of the longest remote name, tags by their commit', () => {
  const text = [
    ref('refs/heads/main', 'a1', '', 'refs/remotes/origin/main', 'origin', 'refs/heads/main', 'ahead 2, behind 120'),
    ref('refs/heads/feature/old', 'a2', '', 'refs/remotes/origin/old', 'origin', 'refs/heads/old', 'gone'),
    ref('refs/remotes/team/a/dev', 'b1'),
    ref('refs/remotes/origin/HEAD', 'a1', '', '', '', '', '', 'refs/remotes/origin/main'),
    ref('refs/tags/v1', 't1', 'c1'),
    '',
  ].join('\n');
  const refs = parseRefs(text, ['origin', 'team', 'team/a']);
  assert.deepEqual(refs.local.map(r => [r.name, r.ahead, r.behind, r.gone]), [['main', 2, 120, false], ['feature/old', 0, 0, true]]);
  assert.deepEqual(refs.remote.map(r => [r.name, r.remote, r.branch]), [['team/a/dev', 'team/a', 'dev']]);
  assert.deepEqual(refs.tags, [{ ref: 'refs/tags/v1', name: 'v1', hash: 'c1' }]);
});

test('log records and name-status lists are split at NUL, so spaces and non-ASCII names stay whole', () => {
  const log = parseLog(['aa', 'bb cc', 'Ana Smith', 'ana@example.test', '100', 'Merge: two words', 'bb', '', 'Bo', 'bo@example.test', '90', 'first', ''].join('\0'));
  assert.deepEqual(log.map(c => [c.hash, c.parents, c.subject]), [['aa', ['bb', 'cc'], 'Merge: two words'], ['bb', [], 'first']]);
  assert.deepEqual(parseNameStatus('M\0dir/a b.txt\0R087\0old \u00fc.js\0new \u00fc.js\0A\0x\0'), [
    { status: 'M', oldPath: 'dir/a b.txt', path: 'dir/a b.txt' },
    { status: 'R', oldPath: 'old \u00fc.js', path: 'new \u00fc.js' },
    { status: 'A', oldPath: 'x', path: 'x' },
  ]);
});

const draw = (history) => {
  const layout = createGraphLayout();
  const rows = history.map(([hash, ...parents]) => layout.add({ hash, parents }));
  return { rows, width: layout.width() };
};
const lines = half => half.map(l => `${l.from}>${l.to}`);

test('graph: a straight history stays in one column and ends at the root', () => {
  const { rows, width } = draw([['c', 'b'], ['b', 'a'], ['a']]);
  assert.deepEqual(rows.map(r => r.column), [0, 0, 0]);
  assert.deepEqual(lines(rows[0].top), []);
  assert.deepEqual(lines(rows[1].top), ['0>0']);
  assert.deepEqual(lines(rows[2].bottom), []);
  assert.equal(width, 1);
});

test('graph: a merge opens a second column that joins again at the fork', () => {
  // m merges b2 into a2; both come from base.
  const { rows, width } = draw([['m', 'a2', 'b2'], ['a2', 'base'], ['b2', 'base'], ['base']]);
  assert.deepEqual(lines(rows[0].bottom), ['0>0', '0>1']);
  assert.deepEqual([rows[1].column, rows[2].column, rows[3].column], [0, 1, 0]);
  assert.deepEqual(lines(rows[3].top), ['0>0', '1>0']);
  assert.notEqual(rows[1].color, rows[2].color);
  assert.equal(width, 2);
});

test('graph: a second tip takes a free column, and a merge of an already open line draws into it', () => {
  const { rows } = draw([['x', 'base'], ['y', 'z', 'base'], ['z', 'base'], ['base']]);
  assert.deepEqual([rows[0].column, rows[1].column], [0, 1]);
  assert.ok(lines(rows[1].bottom).includes('1>0'), 'the second parent is already waited for in column 0');
  assert.deepEqual(lines(rows[3].top).sort(), ['0>0', '1>0']);
});

test('the page of the view runs only its own nonce script and loads nothing from the network', () => {
  const html = pageHtml({ cspSource: 'vscode-webview:', script: 'vscode-webview://x/git.js', style: 'vscode-webview://x/git.css' });
  const nonce = /script-src 'nonce-([^']+)'/.exec(html)[1];
  assert.match(html, new RegExp(`<script nonce="${nonce.replace(/[+/=]/g, '\\$&')}"`));
  assert.match(html, /default-src 'none'/);
  assert.doesNotMatch(html, /https?:|unsafe/);
  const script = fs.readFileSync(path.join(EXTENSION, 'media', 'git.js'), 'utf8');
  assert.doesNotMatch(script, /innerHTML|insertAdjacentHTML|outerHTML|document\.write/);
});

test('a token in a remote URL is not repeated in a message', () => {
  assert.equal(clean('fatal: unable to access https://user:secret@example.test/r.git'), 'fatal: unable to access https://example.test/r.git');
});

test('package.json contributes the panel view and command, and keeps the Java part working in an untrusted workspace', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(EXTENSION, 'package.json'), 'utf8'));
  assert.equal(pkg.version, '0.3.0');
  assert.equal(pkg.engines.vscode, '^1.60.0');
  assert.deepEqual(pkg.activationEvents, ['onLanguage:java', 'onView:tagent.git.view', 'onCommand:tagent.git.show']);
  assert.equal(pkg.contributes.views[pkg.contributes.viewsContainers.panel[0].id][0].id, 'tagent.git.view');
  assert.ok(fs.existsSync(path.join(EXTENSION, pkg.contributes.viewsContainers.panel[0].icon)));
  assert.equal(pkg.capabilities.untrustedWorkspaces.supported, 'limited');
  assert.equal(JSON.parse(fs.readFileSync(path.join(EXTENSION, 'manifest.json'), 'utf8')).version, pkg.version);
});
