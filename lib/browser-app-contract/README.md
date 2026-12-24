# The contract between T-Agent Browser and the server

`bookmarks.js`, `tab-model.js`, `search-engines.js` and `diag-scrub.js` belong to the t-browser repository (`TorinMars/t-browser`, `main/<name>`). They define what the app and the server must agree on: the shape of a bookmark record with its merge rule, and the cleaning of a diagnostics event. `services/browser-bookmarks.js` and `services/browser-diag.js` load them from here.

These are copies. Never edit them here: change the file in t-browser, then replace the copy with the sync script.

```
node scripts/sync-browser-app-contract.js --from <t-browser checkout or unpacked release archive>
node scripts/sync-browser-app-contract.js --check --from <dir>
```

The environment variable `T_BROWSER_DIR` can stand for `--from`; one of the two is needed. The copies follow the release pinned in `browser-app.pin.json`: `node scripts/browser-app-pin.js <version>` renews them.
