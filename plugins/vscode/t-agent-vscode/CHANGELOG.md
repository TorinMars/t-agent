# Changelog

## 0.3.0

- A Git view in the bottom panel ("T-Agent Git", command "T-Agent: Show Git"): branch tree, commit graph with filters, changed files and commit details, checkout, stash and checkout, Update, Pull into Current (Merge), Compare with Current and Fetch all.
- The extension now starts `git`; in an untrusted workspace the Git view is off.

## 0.2.0

- Go to Definition (F12, Cmd+click) for Java: methods, constructors, method references, types, fields and local variables, from the `.java` files of
  the open workspace only. Setting `tagent.java.definition.enabled`, command "T-Agent: Rebuild Java index".
- The extension now has code: it runs in VS Code's extension host and only reads files.

## 0.1.0

- First release: Protocol Buffers (`.proto`) syntax highlighting for proto2, proto3 and editions (`source.proto`), with comment, bracket and auto-closing rules.
