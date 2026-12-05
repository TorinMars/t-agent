# T-Agent for VS Code

A declarative VS Code extension that ships with the T-Agent plugin marketplace (kind `vscode`). It has no runtime code and no dependencies.

## Features

- **Protocol Buffers highlighting** for `.proto` files: proto2, proto3 and editions (`edition = "2023";`).
  - Statements: `syntax`, `edition`, `package`, `import` (`public` / `weak`), `option` (including `(foo.bar).baz` extension names and `{ ... }` aggregate values), `message`, `enum`, `service`, `rpc` (`stream`, `returns`), `oneof`, `map<K, V>`, `extend`, `extensions`, `reserved`, `group`.
  - Field labels (`optional`, `required`, `repeated`), scalar types, fully qualified type names, field numbers and ranges (`1 to max`), field options in `[ ... ]`.
  - Strings with escapes (single and double quotes), numbers (decimal, hex, octal, float, `inf`, `nan`), booleans, line and block comments.
- Comment toggling (`//`, `/* */`), bracket matching and auto-closing pairs.

Colours come from your theme: the grammar uses standard TextMate scopes (`keyword.control`, `storage.type`, `entity.name.type`, `support.type`, `string.quoted`, `constant.numeric`, `comment`, `variable.other`).

## Install

From T-Agent: Settings → Plugin management, the plugin market, `t-agent-vscode`; then put it into VS Code with the server API or `t-attention plugins install-vscode t-agent-vscode` (see "Installing into VS Code" in `docs/design/attention-cli-and-listener.md`).

By hand: build the package with `node scripts/build-vsix.js plugins/vscode/t-agent-vscode` and run `code --install-extension <file>.vsix`.

See `CHANGELOG.md` for versions and `LICENSE.md` for the license.
