# T-Agent Browser: bookmarks and their sync

> The app itself is documented in t-browser (`TorinMars/t-browser`, `docs/design/`); this page is about the server's side. Part of the T-Agent design document; the index of all parts is [DESIGN.md](../../DESIGN.md).

The record and its merge rule are t-browser's `main/bookmarks.js`; the server loads the copy in `lib/browser-app-contract/`. Everything else the app keeps (history, downloads, settings) stays on its computer and is described in t-browser.

## Bookmarks

`createBookmarkStore` (pure, injected `fs`). The two top folders `bar` ("Bookmarks bar") and `other` ("Other bookmarks") are fixed and not stored. Everything else is one **record**: `{ id, kind: 'bookmark' | 'folder', parentId, position, title, url?, addedAt, updatedAt, deleted? }`.

What the merge between engines uses ("Bookmark sync" below):

- A stable id per record (`bk_<uuid>`, made where the record is created), `addedAt` and `updatedAt` in milliseconds (an update always moves `updatedAt` forward, even within one millisecond).
- `position` is a number among the siblings; a record placed between two others takes the number in the middle, so a move changes one record only.
- A deletion keeps the record with `deleted: true` and a newer `updatedAt` (a tombstone, dropped after 180 days when the file is read). A folder deletion tombstones everything in it; `restore(ids)` undoes it (a record whose folder is gone goes to "Other bookmarks").
- `merge(remoteRecords)` applies "the newer `updatedAt` wins per record; a tie goes to the larger JSON text", which gives the same result on every engine in any order of merges (tested both ways); `exportRecords()` gives the records. The sync splits them into 256 buckets by a stable hash of the id (`bucketOf`) and compares one digest per bucket (`bucketDigest`, expired deletions left out). A record whose folder is gone for good goes to "Other bookmarks". Two folders moved into each other on two engines would make a circle: the one with the smallest id goes to "Other bookmarks".
- Only web addresses and the browser's own pages can be bookmarked (`bookmarkableUrl`: no `javascript:`, `data:`, `file:`, `about:blank`).
- `toggle({ url, title })` is the star: it removes the bookmark of that address, or adds one to the bookmarks bar.
- Limits: 200,000 records (deletion marks included; a safety bound far above real use, said on the bookmark page and in the log), 512-character titles, 8,192-character addresses.

## Bookmark sync

The app syncs with the engine of its own computer, and linked engines sync with each other. Every bookmark travels, up to the bound of 200,000 records; only the buckets that differ are sent.

- **App and engine** (t-browser's `main/bookmark-sync.js`; off when the bridge is off): routes under `/api/browser-ext/bookmarks` with the pairing token of item 2.2 (`Authorization: Bearer`, kind `app`, this machine only, no web Origin; mounted before the session gates like pairing). `GET` answers `{ digests, total, limit }`; `POST /chunks { buckets, records }` merges and answers `{ records, skipped }` with the engine's records of those buckets. The app sends the folders of the differing buckets first, then at most 4 MB and 16 buckets a request, and merges all answers in one step. It runs 3 seconds after a change, when the bridge connects, and every 2 minutes (that is how a change from another engine arrives).
- **Engine** (`services/browser-bookmarks.js`): the whole set in the `system_state` rows `browser_bookmarks_chunk_v1:<bucket>`, so a change rewrites one row. The merge rule and the buckets are the app's own (the copy in `lib/browser-app-contract/`). The set is kept in memory once read.
- **Engine and engine** (`services/bookmark-chunk-sync.js`, `routes/bookmark-sync.js`; off with settings sync): capability `bookmarks:chunks`. `GET /v1/browser-bookmarks` gives the digests, `POST /v1/browser-bookmarks/exchange` merges records and answers the peer's records of at most 8 buckets, at most 1 MB a part. Records travel sealed with a key of the link. The folders of the differing buckets go first, both ways, so that no side holds a record without its folder while the rest is on its way. A round runs 2 seconds after a change, when a link comes online and every 5 minutes; what arrived goes on to the other peers, so a chain of links reaches every engine. A round that stops in the middle loses nothing.
- **Mixed versions.** An app without buckets posts every record to `POST /api/browser-ext/bookmarks` and takes the whole set back. An app with buckets and an older engine (405 to `GET`) posts every record in requests of at most 4 MB; that engine keeps what fits its 2 MB, and the bookmark page says how many stay on this computer. An engine without `bookmarks:chunks` gets the row `browser_bookmarks_v1` through the settings sync group `browser-bookmarks`: at most 2 MB of the set (a record in it stays, with its later changes and deletion; new ones join while there is room, folders before what they hold). After a downgrade and a new upgrade the two kinds of rows are merged.
- **The bound.** At 200,000 records the engine takes no new id (`skipped`, a line in its log) and the app adds none; the bookmark page says so.

## Tests

`test/browser-bookmarks.test.js` (the store and the merge of the copy, the engine's set, the app's route), `test/bookmark-chunk-sync.test.js` (the app and three engines with 30,000 bookmarks, mixed versions, the bound).
