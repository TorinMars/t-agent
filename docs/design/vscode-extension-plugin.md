# VS Code extension plugins (kind `vscode`)

> Part of the T-Agent design document. The index of all parts is [DESIGN.md](../../DESIGN.md).

**In this file:** VS Code extension plugins (kind `vscode`): the plugin format and its marketplace checks, the built-in `t-agent-vscode` (Java Go to Definition, proto highlighting; code only for built-in plugins), the `.vsix` packer, installing into the desktop VS Code (service, routes, capability `attention:vscode-install`, CLI), how the grammar is tested.

A plugin of the T-Attention marketplace ([attention-cli-and-listener.md](attention-cli-and-listener.md), "Plugin marketplace") that carries a VS Code
extension, and the step that puts it into VS Code on an engine. The built-in plugin is `t-agent-vscode` (`plugins/vscode/t-agent-vscode/`): Java Go to
Definition (below) and Protocol Buffers (`.proto`) syntax highlighting for proto2, proto3 and editions, written from scratch as a TextMate grammar (`syntaxes/proto.tmLanguage.json`,
scope `source.proto`, standard scope names so every theme colours it) with a language configuration (comments, brackets, auto-closing pairs).
The format for plugin authors is in `plugins/README.md` ("VS Code extension format").

Code: `lib/vsix.js` (the packer), `scripts/build-vsix.js` (its command line), `services/vscode-extension-install.js`, `routes/attention.js`,
`routes/engine-v1.js`, `routes/remote-servers.js`, `scripts/t-attention.js`.

## The plugin and the marketplace

- **Kind `vscode` in the marketplace** (`lib/plugin-store.js` `KINDS`, `kindFolder('vscode')` is `vscode`, not `vscodes`): a VS Code extension, declarative for everything that is downloaded or linked. The plugin folder is the extension (`package.json`, grammars, ...) with T-Agent's `manifest.json` at its root (`{ name, version, kind: "vscode", description }`; the file is not packed into the extension). `checkPluginManifest` also reads the extension's `package.json` (`lib/vsix.js` `readPackage`: `name`, `publisher`, `version`, `engines.vscode`) and refuses an extension with code (`main`, `browser`), `extensionDependencies` or `dependencies` (`declarativeProblem`: 400 INVALID_PLUGIN).
- **Code is for built-in plugins only.** The installer (`resolvePlugin`) passes `allowCode` to `declarativeProblem` only for a real folder under the repository's own `plugins/vscode/` (not a link there). The decision is the folder the plugin comes from, never its name, extension id or a field of its manifest: an installed or linked plugin that calls itself `t-agent-vscode` and has `main` is refused. `allowCode` lets `main` through; `browser`, `extensionDependencies` and `dependencies` stay refused for every plugin. The `.vsix` takes `ExtensionKind` from `package.json` (else `workspace,ui`). The preview carries `manifest.extension = { id, version, engine }` and the warning "A VS Code extension is only copied; no code runs when it is installed ...". Prepare, confirm, update, remove and link work as for the other kinds; nothing is loaded or run at install time (no reload, unlike a notifier). The official index lists the built-in `t-agent-vscode` (`plugins/vscode/t-agent-vscode/`, protobuf highlighting). The page shows the kind with the existing filter and card (`market-model.mjs` `KINDS`: "VS Code extensions", `KIND_LABELS`: "VS Code extension"); `t-attention plugins search --kind vscode`.

## Installing into VS Code

- **Installing into VS Code** (`services/vscode-extension-install.js`, `lib/vsix.js`, `scripts/build-vsix.js`): a second, explicit step after the plugin is in place (built in, installed or linked). `installExtension({ plugin, target })` builds the extension into a `.vsix` (deterministic zip written with `zlib`: `[Content_Types].xml`, `extension.vsixmanifest`, `extension/...`, fixed time stamp, sorted files) in a temp folder and runs the VS Code CLI: `code --install-extension <file> --force`, with `execFile` and an argument array (never a shell), as the terminal user and with that user's environment (no `SESSION_SECRET`, no `VSCODE_IPC_HOOK_CLI`). It goes into the person's VS Code on that machine (`target` `desktop`, the default; `both`, sent by older pages, means the same; `web`, the removed VS Code in the browser, is refused). `code` is found on `VSCODE_CLI_PATH`, then PATH, then in the Mac app (`defaultCliContext`). Installs run one at a time; the temp folder is removed afterwards.
  - Routes: `GET /api/attention/market/plugins/:name/vscode` -> `{ plugin, extension: { id, version }, cli: { found }, targets: { desktop } }` (`{ installed, version, up_to_date }` from `code --list-extensions --show-versions`, or `{ error: 'VSCODE_LIST_FAILED', detail }`; `targets` is `{}` and `cli.found` false when there is no `code`); `POST` the same path with `{ target? }` -> `{ ok, plugin, extension, results: [{ target, ok, version?, error?, detail }] }`. The same rules as the other market routes (browser session, or a token with "Can manage plugins"; any other token 403 TOKEN_NOT_ALLOWED). Errors `{ error, message }`: 409 `VSCODE_NOT_INSTALLED` (no `code`), 404 `VSCODE_PLUGIN_NOT_FOUND`, 400 `VSCODE_PLUGIN_KIND`, `VSCODE_EXTENSION_INVALID`, `VSCODE_INVALID_TARGET`, 502 `VSCODE_INSTALL_FAILED` (`results` is in the body).
  - Linked engines: capability `attention:vscode-install` in `/v1/info`; `GET|POST /v1/attention/market/plugins/:name/vscode` (scope `engine:admin`, routes/engine-v1.js) and the page server's proxy `GET|POST /api/remote-servers/:id/attention/market/plugins/:name/vscode` (routes/remote-servers.js), which answers 501 `VSCODE_INSTALL_UNSUPPORTED` for an engine without the capability.
  - CLI: `t-attention plugins install-vscode <name> ` (prints the result; `--json`).
  - A linked engine on an older version also answers with a `web` target; the page ignores it.
  - The page: a status line, the button "Install into VS Code" and a dialog on the Marketplace card and in the Installed tab ("Install into VS Code" in "Plugins tabs and Marketplace" of [page-attention-settings.md](page-attention-settings.md); `scripts/h5-shell/VscodeInstall.jsx`, `vscode-install-model.mjs`). It reads the status route when the card is drawn and again after each install. Not on the page yet: the linked engine's own Marketplace tab (the page has no market listing route for a linked engine), so the proxy route is used by the code but not reached from the page.

## The packer (`lib/vsix.js`, `scripts/build-vsix.js`)

`buildVsix(folder)` writes a `.vsix` with Node built-ins only: `[Content_Types].xml` first, `extension.vsixmanifest` second, then `extension/<file>` in sorted
order; deflate where it shrinks, UTF-8 names, the DOS time 1980-01-01 00:00 and unix mode 644, so the same folder always gives the same bytes. The manifest
takes identity, engine, categories, tags, description and the README, CHANGELOG and license assets from `package.json` and the folder. T-Agent's own
root `manifest.json`, `.install.json`, `.git`, `node_modules`, `*.vsix` and OS files are left out; links, other file types, more than 2000 files and more
than 20 MiB are refused (`VsixError`: `VSIX_*`). `node scripts/build-vsix.js <folder> [--out <file or folder>]` prints the path it wrote. A built `.vsix`
is never committed.

## The Git view

Since 0.3.0 the extension also has a Git view in the bottom panel (branches, commit graph, update, pull and compare): [vscode-git.md](vscode-git.md). It starts `git`, so the sentence below about the Java part (no child processes) holds for Java only, and `untrustedWorkspaces` is "limited": the Git view is off in an untrusted workspace, Java works.

## Java: Go to Definition

`main` is `extension.js` (plain CommonJS, no dependencies, no build), activated by the language `java`. It only reads files: no network, no child processes, no writes, no telemetry. `extensionKind` is `workspace`, the Java part works in untrusted workspaces too, virtual workspaces not. Setting `tagent.java.definition.enabled` (default on), command `tagent.java.rebuildIndex`. Only sources of the open workspace are read: nothing from Maven, Gradle or the JDK (the owner's choice). The text is English only (a `package.nls.zh-cn.json` would break the repository's rule on where Chinese may be). What resolves and what does not is listed in the extension's `README.md`.

| File | Part |
|---|---|
| `java/lexer.js`, `java/parse.js` | a tolerant recursive descent parser; never throws, every loop moves forward, nesting is capped at 300 |
| `java/locate.js` | the name under the cursor, and what is visible there (locals, pattern bindings, lambda parameters, enclosing classes) |
| `java/resolve.js`, `java/lombok.js` | types, members, hierarchy, generics, overloads, chains, what Lombok generates |
| `java/index.js`, `java/files.js` | simple name to paths; parsed files by modification time or editor version (600 files, 48 MiB of source) |
| `extension.js` | the only file that uses `vscode` |

- **Never everything.** The work folder can hold hundreds of thousands of `.java` files. The index holds paths only, from one `findFiles` (`node_modules` and `.git` excluded by the glob), then `isIndexed` in `java/index.js` drops `target`, `build`, `out` and `bin`, keeps `target/generated-sources` and `build/generated`, and treats those words below `src/<set>/java/` as package names. It is built on the first request that has to leave the current file, with a status bar item, and yields every 2000 paths. Files are parsed on demand, without method bodies (only the current file has its bodies parsed).
- **Following changes.** A file system watcher adds and removes paths; a renamed folder or a changed set of workspace folders drops the index; a file that is gone is dropped when it is read. Changes the watcher misses need the rebuild command.
- **Cancellation.** The request's token is checked before every file load; a cancelled request stops waiting for the index, which goes on for the next one.
- **No guessing.** A receiver whose type is not in the workspace gives no result, and a method is never found by its name alone.
- **Several copies.** Among files with the same qualified name, those sharing the most leading folders with the current file win; equally close ones are all listed for a type.
- **Next to `redhat.java`.** VS Code asks all definition providers and waits for all of them. Go to Definition sorts the answers and drops equal ones by URI and both ends of the range (`ReferencesModel` in `src/vs/editor/contrib/gotoSymbol/browser/referencesModel.ts`, `_compareReferences` with `Range.compareRangesUsingStarts`), so the range here is exactly the name. The Cmd+hover link counts the answers before that (`goToDefinitionAtPosition.ts`, `results.length`), so it can say "Click to show 2 definitions" and show no preview. Different places (another copy of a class) are listed as two. Tried on 2026-12-22 in the official server-web build of VS Code with `redhat.java` 1.59.0, which stayed in its LightWeight mode on a two-file workspace: alone it returned the same range as this extension, with both on there was one result and F12 jumped straight there, and the Cmd+hover hint said "Click to show 2 definitions". Its Standard mode was not reached.
- **Measured** (same day, same program, 50,002 small files): the first jump after activation, index included, 328 ms; later ones 2 to 4 ms. The first request of a window can be empty when it is asked before the extension has activated (activation is on opening a Java file).
- **Tests:** `test/vscode-java-definition.test.js` (parser and resolver over invented sources, `test-support/java-definition.js`), `test/vscode-java-extension.test.js` (`extension.js` with a fake `vscode` module).

## The grammar and how it is tested

The grammar uses only the regular expression syntax that JavaScript and Oniguruma share (no `\h`, `\G`, possessive quantifiers, inline flags or named
groups), so it can be run in a test without a native engine. Structure: top level patterns for comments, strings, statements (`syntax`, `edition`,
`package`, `import`, `option`), blocks (`message`, `enum`, `service`, `extend`, `oneof`, `group`, `rpc`), `map<K, V>`, `reserved` and `extensions` (with
`to` and `max`), labels, scalar types, field types, field names (an identifier followed by `= number`), field options in `[ ... ]` and numbers. An
`option` and a field option share one body: names (including `(foo.bar).baz`), `=`, values, enum constants and `{ ... }` aggregates in text format.
A block ends at its own `}`; an `rpc` ends at `;` or after its `{ ... }` body.
`vscode-textmate` and `vscode-oniguruma` are not dependencies, so `test/vscode-proto-grammar.test.js` runs the grammar with `test-support/mini-textmate.js`
(a small interpreter: JavaScript regular expressions, match and begin/end rules, captures with their own patterns, includes, the end pattern winning a
tie). It proves the rules, scopes and nesting for a sample of every construct; it is not the real engine, and the colours in a real VS Code were not seen.

- Tests of the `vscode` kind: `test/vscode-extension-install.test.js` (a fake `code` in a temp folder, `test-support/fake-code-extensions.js`; no real VS Code), `test/build-vsix.test.js` (the .vsix layout, read back with a small zip reader), `test/vscode-proto-grammar.test.js` (the grammar of `t-agent-vscode`, run by `test-support/mini-textmate.js` with JavaScript regular expressions: vscode-textmate and vscode-oniguruma are not dependencies, so the grammar is kept to the syntax both regular expression engines share and that is checked), plus cases in `test/attention-market.test.js` and `test/market-model.test.js`.
