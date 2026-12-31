# The Git view of the VS Code extension

> Part of the T-Agent design document. The index of all parts is [DESIGN.md](../../DESIGN.md).

The built-in VS Code extension `t-agent-vscode` ([vscode-extension-plugin.md](vscode-extension-plugin.md)) has a Git view, "T-Agent Git", in the
bottom panel (`contributes.viewsContainers.panel` and a webview view `tagent.git.view`, command `tagent.git.show`), laid out like a JetBrains "Git Log"
window: branches, the log with its graph, and the changes of a commit. What a person can do with it is in the extension's `README.md`.
Activation: `onView:tagent.git.view`, `onCommand:tagent.git.show`, and the Java language as before; `engines.vscode` stays `^1.60.0`.

| File | Part |
|---|---|
| `git/run.js` | `execFile` with an argument array, never a shell; no prompts (`GIT_TERMINAL_PROMPT=0`, empty askpass), time limits, `GIT_OPTIONAL_LOCKS=0` for reads, `LC_ALL=C`; tokens in URLs are removed from messages |
| `git/parse.js`, `git/graph.js` | NUL separated output of `for-each-ref`, `log -z` and `--name-status -z`; the lane layout of the graph |
| `git/repo.js` | finding repositories, the log and its filters, commit details, compare, and every write |
| `git/view.js` | the only git file that uses `vscode`: messages of the webview, diff documents (`tagent-git:`), progress, notices, watching the git directory |
| `git/html.js`, `media/git.js`, `media/git.css` | the page: strict CSP with a nonce, no remote resources, all text through `textContent`, VS Code theme variables |

Rules:

- **Only listed names.** The webview sends ref names and hashes; the node side accepts only those it sent. A name that starts with `-` never reaches git.
- **Writes** are one at a time with a progress notice, then everything is read again. There is no push, reset, branch deletion or force option.
  Update of the current branch fetches its remote and merges the upstream (`--no-edit`); of another branch it is `git fetch <remote> <ref>:<branch>`, so only
  a fast-forward is possible. "Pull into Current" fetches that one remote branch and merges it. A conflicting merge stays; the view shows the operation
  and offers Abort Merge. Stash and Checkout is `stash push -u`, checkout, `stash pop`; a pop conflict keeps the stash.
- **Filters** are done by git, so they find commits beyond the loaded page. With a text, user or date filter the history is not contiguous and no graph
  is drawn; with a path filter `--parents` keeps the graph. A text that is a commit hash shows that commit. The log is paged by 500 (`--date-order`).
  Which commits are in `HEAD` comes from `rev-list HEAD`, read once per `HEAD`.
- **Compare with Current** is `git diff --name-status -M <ref>` against the working tree plus untracked files; the left side of a file's diff is the
  file at that ref, the right side the real file.
- **Outside changes** are seen with `fs.watch` on the git directory, the common directory and the folders under `refs/` (debounced).
- **Repositories** are the ones holding the workspace folders and the folders one level below; the one of the active file is the default, with a picker
  when there are several. `.git` may be a file (worktree).
- **Trust.** Git can run programs that a repository configures, so the view runs no git in an untrusted workspace.

Tests: `test/vscode-git.test.js` (parsers, graph, page, package.json), `test/vscode-git-actions.test.js` (the controller with a fake `vscode` against
temporary repositories and a local bare remote), `scripts/test-vscode-git-browser.cjs` (the page in Chromium with a stubbed `acquireVsCodeApi`).
It has not been run in a real VS Code.

Limits: a file that is not UTF-8 text shows garbled in a diff; submodule entries have an empty side; tags and branch lists show at most 500 entries each
until searched.
