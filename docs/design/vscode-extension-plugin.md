# VS Code extension plugins (kind `vscode`)

> Part of the T-Agent design document. The index of all parts is [DESIGN.md](../../DESIGN.md).

A plugin of the T-Attention marketplace ([attention-cli-and-listener.md](attention-cli-and-listener.md), "Plugin marketplace") that carries a VS Code
extension, and the step that puts it into VS Code on an engine. The built-in plugin is `t-agent-vscode` (`plugins/vscode/t-agent-vscode/`): Protocol
Buffers (`.proto`) syntax highlighting for proto2, proto3 and editions, written from scratch as a TextMate grammar (`syntaxes/proto.tmLanguage.json`,
scope `source.proto`, standard scope names so every theme colours it) with a language configuration (comments, brackets, auto-closing pairs).
The format for plugin authors is in `plugins/README.md` ("VS Code extension format").

Code: `lib/vsix.js` (the packer), `scripts/build-vsix.js` (its command line), `services/vscode-extension-install.js`, `routes/attention.js`,
`routes/engine-v1.js`, `routes/remote-servers.js`, `scripts/t-attention.js`. How the browser VS Code finds its extensions: "Extensions" in
[vscode-web.md](vscode-web.md).

## The plugin and the marketplace

- **Kind `vscode` in the marketplace** (`lib/plugin-store.js` `KINDS`, `kindFolder('vscode')` is `vscode`, not `vscodes`): a declarative VS Code extension. The plugin folder is the extension (`package.json`, grammars, ...) with T-Agent's `manifest.json` at its root (`{ name, version, kind: "vscode", description }`; the file is not packed into the extension). `checkPluginManifest` also reads the extension's `package.json` (`lib/vsix.js` `readPackage`: `name`, `publisher`, `version`, `engines.vscode`) and refuses an extension with code (`main`, `browser`), `extensionDependencies` or `dependencies` (`declarativeProblem`: 400 INVALID_PLUGIN). The preview carries `manifest.extension = { id, version, engine }` and the warning "A VS Code extension is only copied; no code runs when it is installed ...". Prepare, confirm, update, remove and link work as for the other kinds; nothing is loaded or run at install time (no reload, unlike a notifier). The official index lists the built-in `t-agent-vscode` (`plugins/vscode/t-agent-vscode/`, protobuf highlighting). The page shows the kind with the existing filter and card (`market-model.mjs` `KINDS`: "VS Code extensions", `KIND_LABELS`: "VS Code extension"); `t-attention plugins search --kind vscode`.

## Installing into VS Code

- **Installing into VS Code** (`services/vscode-extension-install.js`, `lib/vsix.js`, `scripts/build-vsix.js`): a second, explicit step after the plugin is in place (built in, installed or linked). `installExtension({ plugin, target })` builds the extension into a `.vsix` (deterministic zip written with `zlib`: `[Content_Types].xml`, `extension.vsixmanifest`, `extension/...`, fixed time stamp, sorted files) in a temp folder and runs the VS Code CLI: `code [--extensions-dir <home>/server/extensions] --install-extension <file> --force`, with `execFile` and an argument array (never a shell), as the terminal user and with the same environment as `code serve-web` (no `SESSION_SECRET`). `target`: `desktop` (the person's VS Code on this machine, its own folder), `web` (the VS Code in the browser of this engine: the extensions folder of its `--server-data-dir`, see "Extensions" in `vscode-web.md`) or `both` (default; a target that fails does not stop the other). `code` is found like `services/vscode-web.js` finds it (`VSCODE_CLI_PATH`, PATH, the Mac app). Installs run one at a time; the temp folder is removed afterwards.
  - Routes: `GET /api/attention/market/plugins/:name/vscode` -> `{ plugin, extension: { id, version }, cli: { found }, targets: { desktop, web } }` (each `{ installed, version, up_to_date }` from `code --list-extensions --show-versions`, or `{ error: 'VSCODE_LIST_FAILED', detail }`; `targets` is `{}` and `cli.found` false when there is no `code`); `POST` the same path with `{ target? }` -> `{ ok, plugin, extension, results: [{ target, ok, version?, error?, detail }] }`. The same rules as the other market routes (browser session, or a token with "Can manage plugins"; any other token 403 TOKEN_NOT_ALLOWED). Errors `{ error, message }`: 409 `VSCODE_NOT_INSTALLED` (no `code`), 404 `VSCODE_PLUGIN_NOT_FOUND`, 400 `VSCODE_PLUGIN_KIND`, `VSCODE_EXTENSION_INVALID`, `VSCODE_INVALID_TARGET`, 502 `VSCODE_INSTALL_FAILED` (every target failed; `results` is in the body).
  - Linked engines: capability `attention:vscode-install` in `/v1/info`; `GET|POST /v1/attention/market/plugins/:name/vscode` (scope `engine:admin`, routes/engine-v1.js) and the page server's proxy `GET|POST /api/remote-servers/:id/attention/market/plugins/:name/vscode` (routes/remote-servers.js), which answers 501 `VSCODE_INSTALL_UNSUPPORTED` for an engine without the capability.
  - CLI: `t-attention plugins install-vscode <name> [--target desktop|web|both]` (prints one line per target; `--json`).
  - The page: a status line, the button "Install into VS Code" and a dialog on the Marketplace card and in the Installed tab ("Install into VS Code" in "Plugins tabs and Marketplace" of [page-attention.md](page-attention.md); `scripts/h5-shell/VscodeInstall.jsx`, `vscode-install-model.mjs`). It reads the status route when the card is drawn and again after each install. Not on the page yet: the linked engine's own Marketplace tab (the page has no market listing route for a linked engine), so the proxy route is used by the code but not reached from the page.

## The packer (`lib/vsix.js`, `scripts/build-vsix.js`)

`buildVsix(folder)` writes a `.vsix` with Node built-ins only: `[Content_Types].xml` first, `extension.vsixmanifest` second, then `extension/<file>` in sorted
order; deflate where it shrinks, UTF-8 names, the DOS time 1980-01-01 00:00 and unix mode 644, so the same folder always gives the same bytes. The manifest
takes identity, engine, categories, tags, description and the README, CHANGELOG and license assets from `package.json` and the folder. T-Agent's own
root `manifest.json`, `.install.json`, `.git`, `node_modules`, `*.vsix` and OS files are left out; links, other file types, more than 2000 files and more
than 20 MiB are refused (`VsixError`: `VSIX_*`). `node scripts/build-vsix.js <folder> [--out <file or folder>]` prints the path it wrote. A built `.vsix`
is never committed.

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
