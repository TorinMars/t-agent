# News

Part of [DESIGN.md](../../DESIGN.md).

In this file: the News app (an RSS and Atom reader), where its data lives, fetching, parsing, the screen and the API.

## The gate

App `news` (kind app, lazy screen `news`, web, default **on** because nothing runs until it is opened, pinnable, can be turned off, settings `app:news`, no tcli group, surface and test area `news`). No timer and no background work.

## Default feeds

OpenAI News, Google DeepMind Blog, Hugging Face Blog, Hacker News (100+ points), Simon Willison's blog, TechCrunch AI, ITHome (the Chinese UI translates the name of this one while it is the default). Seeded once (`news_seeded_v1`), so a removed default never comes back.

## Where the feeds live

On the main engine, like Mail: `services/news-home.js` (feature `news`, capability `news:home`, an allow list of exact routes) over `services/personal-home.js`. Other engines keep nothing and forward. With no main engine (or an older one without the capability) each engine keeps its own feeds. No replication and no settings-sync group; feeds added on an engine before a main engine was marked are not handed over.

## Storage

`news_feeds` and `news_articles` (schema 36, `db/schema.sql`). The newest 200 articles of each feed by date are kept (all items are parsed first); an article's read state stays with its row; an item without a date gets the time it was first seen. A removed feed stays for an hour for Undo, then goes with its articles.

## Fetching

`lib/safe-fetch.js` (https, public addresses, the checked address pinned) with a 5 MB limit, `User-Agent: T-Agent-News`, a feed `Accept` header and a 20 s limit per feed. Two options were added to `safeFetch` and change nothing for other callers: `raw` (Buffer body and headers) and `proxyAgent` (`githubAgent` of `lib/local-proxy.js`, which follows `HTTPS_PROXY` and `NO_PROXY`; one direct attempt when the proxy cannot connect). Through a proxy the proxy resolves the host name; the name is still resolved and checked here first, so a name that does not resolve here, or resolves to a private address, is refused. One exception: through the proxy a Teredo answer (`2001::/32`, what a polluted DNS gives for some blocked sites, seen for huggingface.co) is left out of the check; it is never connected to. A feed compressed with gzip, Brotli or deflate although identity was asked for (DeepMind) is unpacked, within the same 5 MB.

**Retries.** A source that is not reached, is cut off or late, or answers 5xx, is tried again: 3 attempts in total, after 1 s and then 3 s, each with the same proxy-then-direct route (`readRetrying` of `services/news.js`; some hosts, such as hnrss.org, drop the TLS handshake now and then). All attempts and pauses of one source stay within 35 s: an attempt gets at most what is left, and none starts with less than 3 s. A refused address, a 4xx, a file that is too large and an answer that is not a feed are not tried again. Adding a source does the same.

At most four feeds are read at once. A refresh reads the feeds that are on and older than 10 minutes (1 minute when the last read failed; still only when a refresh is asked for), or all of them when the person presses Refresh; concurrent refreshes share one run. A request waits 45 s at most and answers `pending` (the call to the main engine allows 60 s). A failing feed keeps its last error and never fails the others.

## Parsing

`services/news-feed.js`, with `fast-xml-parser` (pinned): RSS 2.0, Atom and RDF; charset from the answer's header or the XML declaration. The parser expands no entity (a document type is dropped); the entities feeds use are decoded here, and CDATA is taken literally. Relative links are made absolute.

## The screen

`scripts/h5-shell/NewsApp.jsx`, in the shared frame, as the approved prototype `pr-mom5gf57to`. A computer has three columns: the sources with their unread counts ("All sources" first, a warning sign on a source that failed; 192px), the list (440px; 160 and 360 below 1200px) and the reader. A phone has one scrolling row of chips with the counts, then the list; the reader is a sub-page. Above the list: "All | Unread only (n)", "Mark all read" (the chosen source, with Undo) and, when a source failed, one line naming it with Retry (every feed is read again). A row is the title (one line on a computer, two on a phone; bold with a dot while unread) over the source and the age in the monospace family (`MONO_FONT` of the theme). "Load more" pages on. Opening an article marks it read. The reader shows the title, source, author, date, "Open original" and the feed's content in the sandboxed frame. An item whose feed sends no text shows its title, "Open original" and the link; a link-only item of hnrss.org (Hacker News) shows the link, the discussion, the points and comments, with a "Comments" button (`readable` of `services/news.js`). The article page itself is never fetched.

The gear opens "News settings" in the panel: the sources with address, last error, switch and Remove with Undo, and the form that adds one (the feed is read first). It is one component (`NewsSettings.jsx`), which is also the app's page `app:news` in Settings. `?news=1` opens the app.

Feed content is shown as given (cleaned by `lib/mail-html.js` `sanitize`, drawn by `frameDocument` in a sandboxed frame with the page's colours). Remote images load, so a feed's image server sees that the article was opened.

## The API

`/api/news` (`routes/news.js`): `GET|POST /feeds`, `PATCH|DELETE /feeds/:id`, `POST /feeds/:id/restore`, `POST /articles/list`, `GET /articles/:id`, `POST /articles/:id/mark`, `POST /articles/mark-all`, `POST /articles/mark-many`, `POST /refresh`.
