# T-Agent for VS Code

A VS Code extension that ships with the T-Agent plugin marketplace (kind `vscode`). It has no dependencies. It has code that runs in VS Code's extension host. The Java feature only reads files. The Git view (since 0.3.0) starts `git`, which changes the repository when you ask it to and contacts your remotes when you Update, Pull or Fetch. The extension collects nothing and loads nothing from the network itself.

## Features

- **Protocol Buffers highlighting** for `.proto` files: proto2, proto3 and editions (`edition = "2023";`).
  - Statements: `syntax`, `edition`, `package`, `import` (`public` / `weak`), `option` (including `(foo.bar).baz` extension names and `{ ... }` aggregate values), `message`, `enum`, `service`, `rpc` (`stream`, `returns`), `oneof`, `map<K, V>`, `extend`, `extensions`, `reserved`, `group`.
  - Field labels (`optional`, `required`, `repeated`), scalar types, fully qualified type names, field numbers and ranges (`1 to max`), field options in `[ ... ]`.
  - Strings with escapes (single and double quotes), numbers (decimal, hex, octal, float, `inf`, `nan`), booleans, line and block comments.
- Comment toggling (`//`, `/* */`), bracket matching and auto-closing pairs.

Colours come from your theme: the grammar uses standard TextMate scopes (`keyword.control`, `storage.type`, `entity.name.type`, `support.type`, `string.quoted`, `constant.numeric`, `comment`, `variable.other`).

## Git view

Open it from the bottom panel ("T-Agent Git") or with **T-Agent: Show Git**. It has three columns.

- **Branches:** `HEAD`, local branches (the current one first, with incoming `↙` and outgoing `↗` counts), remote branches and tags, with a search box. Click a branch to filter the log; double-click a local branch to check it out.
- **Log:** a commit graph with ref labels, author and date. Your own commits are bold, merges are dim, commits in `HEAD` are tinted. Filters by text or hash (regex, match case), branch, user, date and path; 500 commits at a time.
- **Changes:** the files of the selected commit (a click opens a diff; for a merge commit you can pick the parent) and its message, author and branches.

Right-click (or Shift+F10) a branch:

- Local: **Checkout**, **Update** (the current branch fetches and merges its upstream; another branch only fast-forwards), **Compare with Current**.
- Remote: **Checkout** (creates a tracking branch), **Pull into Current (Merge)**, **Compare with Current**.
- Tag: **Checkout** (detached `HEAD`), **Compare with Current**.

Compare with Current lists the files that differ; a click shows the selected branch on the left and your working file (editable, uncommitted changes included) on the right. A checkout that local changes would block offers **Stash and Checkout**. A merge with conflicts is left in place, with **Open Source Control** and **Abort Merge**.

There is no push, reset, branch deletion or force option. It uses the `git.path` setting when set. It never asks for a password: a remote that needs one must already be signed in (credential helper or SSH agent). In an untrusted workspace the view is off.

## Java: Go to Definition

F12 or Cmd+click on a name in a `.java` file jumps to its declaration **in the source files of the open workspace**. It never looks into Maven, Gradle or JDK libraries.

What it resolves:

- Method calls: unqualified (this class, what it extends and implements, outer classes, static imports), `this.`, `super.`, `Type.method()`, `variable.method()` (local, parameter, field, pattern variable, `var`), chains such as `a.b().c()` through declared return types, with simple generics.
- `Foo::bar`, `new Foo(...)`, `this(...)`, `super(...)`.
- Types, fields, local variables, enum constants, record components.
- Overloads by the number of arguments and their simple types; when that does not decide, all candidates are listed.
- Lombok: a getter, setter, `withX`, `builder()`, builder method or `log` that is not written in the source leads to the field or the annotation.

Limits:

- When the type before the dot comes from a library, nothing is found. Nothing is guessed from a method name.
- A lambda parameter without a written type has no known type, so calls on it find nothing.
- Stream and other library results (`list.get(0).x()`) have no known type.
- Only `.java` files named after their type are found from other files; a second top-level class in a file is found only from that file.
- Build output (`target`, `build`, `out`, `bin`) is left out, except `target/generated-sources` and `build/generated`.
- With several copies of a class in one workspace, the one sharing the longest path with the current file is used.
- No references, rename, completion, hover or go to implementation.

The first jump that leaves the current file builds a list of the workspace's `.java` paths (a status bar message shows it; no file is read for it). Files are parsed when a jump needs them. New and deleted files are followed; after large changes made outside VS Code, run **T-Agent: Rebuild Java index**.

Setting: `tagent.java.definition.enabled` (default on). Works in trusted and untrusted workspaces, in desktop VS Code and in the VS Code in the browser. Another Java extension (for example Language Support for Java by Red Hat) can stay installed: VS Code asks both; F12 and Cmd+click list an identical place once (the Cmd+hover hint may still say "Click to show 2 definitions", because VS Code counts there before merging).

## Install

From T-Agent: Settings → Apps and plugins, `t-agent-vscode`; then put it into VS Code with the server API or `t-attention plugins install-vscode t-agent-vscode` (see "Installing into VS Code" in `docs/design/attention-cli-and-listener.md`).

By hand: build the package with `node scripts/build-vsix.js plugins/vscode/t-agent-vscode` and run `code --install-extension <file>.vsix`.

See `CHANGELOG.md` for versions and `LICENSE.md` for the license.
