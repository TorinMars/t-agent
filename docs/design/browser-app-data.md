# T-Agent Browser: bookmarks and their sync

> The app itself is documented in t-browser (`TorinMars/t-browser`, `docs/design/`); this page is about the server's side. Part of the T-Agent design document; the index of all parts is [DESIGN.md](../../DESIGN.md).

The record and its merge rule are t-browser's `main/bookmarks.js`; the server loads the copy in `lib/browser-app-contract/`. Everything else the app keeps (history, downloads, settings) stays on its computer and is described in t-browser.

## Bookmarks

`createBookmarkStore` (pure, injected `fs`). The two top folders `bar` ("Bookmarks bar") and `other` ("Other bookmarks") are fixed and not stored. Everything else is one **record**: `{ id, kind: 'bookmark' | 'folder', parentId, position, title, url?, addedAt, updatedAt, deleted? }`.

What the merge between engines uses ("Bookmark sync" below):

- A stable id per record (`bk_<uuid>`, made where the record is created), `addedAt` and `updatedAt` in milliseconds (an update always moves `updatedAt` forward, even within one millisecond).
- `position` is a number among the siblings; a record placed between two others takes the number in the middle, so a move changes one record only.
- A deletion keeps the record with `deleted: true` and a newer `updatedAt` (a tombstone, dropped after 180 days when the file is read). A folder deletion tombstones everything in it; `restore(ids)` undoes it (a record whose folder is gone goes to "Other bookmarks").
- `merge(remoteRecords)` applies "the newer `updatedAt` wins per record; a tie goes to the larger JSON text", which gives the same result on every engine in any order of merges (tested both ways); `exportRecords()` gives the records. A record whose folder is gone for good goes to "Other bookmarks". Two folders moved into each other on two engines would make a circle: the one with the smallest id goes to "Other bookmarks".
- Only web addresses and the browser's own pages can be bookmarked (`bookmarkableUrl`: no `javascript:`, `data:`, `file:`, `about:blank`).
- `toggle({ url, title })` is the star: it removes the bookmark of that address, or adds one to the bookmarks bar.
- Limits: 50,000 records, 512-character titles, 8,192-character addresses.

## Bookmark sync

The app syncs with the engine of its own computer, and settings sync carries the set to the other engines.

- **App and engine** (t-browser's `main/bookmark-sync.js`; off when the bridge is off): `POST /api/browser-ext/bookmarks` with the pairing token of item 2.2 (`Authorization: Bearer`, kind `app`, this machine only, no web Origin; mounted before the session gates like pairing). A plain request and not a socket message, because a socket request is limited to 64 KB. The app sends every record, deletions included; the engine merges and answers `{ records, skipped }`, which the app merges. It runs 3 seconds after a change, when the bridge connects, and every 2 minutes (that is how a change from another engine arrives). An app that is not paired, or an older engine, is left alone.
- **Engine** (`services/browser-bookmarks.js`): the `system_state` row `browser_bookmarks_v1`; settings sync group `browser-bookmarks` (shared, not core, merged per record, `aheadOfSync` sends the union back). The merge rule is the app's own (`cleanRecord`, `newerRecord` of `bookmarks.js`, loaded from the copy in `lib/browser-app-contract/`).
- **Size limit.** The app can grow the engine's set to 2 MB (about 7,000 bookmarks), so that it fits a settings sync envelope. New records over that stay on that computer only (`skipped`, a line in the app's log; the page does not show it). Changes and deletions of records already held always go through.

## Tests

`test/browser-bookmarks.test.js` (the store and the merge of the copy, the engine's set, the app's route).
