// The help topics of `tcli browser help <topic>` ("Help topics and the two skills" in docs/design/tcli.md). The browser skill (rules/skills/browser/SKILL.md)
// keeps only the rules an agent must know before its first command; every command, option and error is described here, in the command itself, so the text
// always matches the installed version. The summary (HELP of scripts/tcli-browser.js) lists the commands and these topics. The `errors` topic is built from the
// same table as the `hint:` lines (lib/browser-error-hints.js), so the two cannot drift. Node built-ins only.
const { HINTS } = require('../lib/browser-error-hints');

const TABS = `tcli browser help tabs: which tabs you may use, opening, closing, focus

The tab rule
  The extension uses only two kinds of tabs:
  - tabs T-Agent opened itself (open), in a Chrome tab group named "T-Agent", in T-Agent's own Chrome window;
  - tabs the person handed over (the extension button "Let T-Agent use this tab", or the T-Agent side panel: see
    help panel). They can take them back at any time.
  Every other tab answers TAB_NOT_ALLOWED (exit 2). chrome:// pages, the Chrome Web Store and other extension
  pages answer TAB_NOT_SCRIPTABLE. Do not get around this: ask the person to hand the page over, or open the same
  address in a new tab. close on a handed tab only releases it; it is never closed.

Commands
  status [--verbose]       the connected browser (exit 4 when none is connected); --verbose adds the extension's
                           method names and recent tab events
  tabs                     the tabs you may use ("*" = active), then a line "N more tabs in a T-Agent group are not
                           under T-Agent's control" when the person moved tabs out of reach: leave those alone,
                           T-Agent never closes them
  open <url>               a new tab in the "T-Agent" group, in T-Agent's own window behind the person's windows:
                           it never takes their focus
    --active               show it to the person (only when they asked to see the page)
    --keep                 keep it open after your turn; tell the person it is there (the "T-Agent" group in
                           T-Agent's window)
    --record [--background] [record options]  record from the first load (help record)
  close [tab]              close a T-Agent tab (a handed tab is released, never closed). TAB_NOT_CLOSED: the page
                           stayed open (it may ask "leave this page?"): dialog accept (help actions), or ask the
                           person to close it in Chrome; the tab is still yours
  go [tab] <url> [--no-wait]       navigate (waits for the load unless --no-wait)
  back | forward | reload [--no-wait]
  activate <tab>           bring a tab to the front (only when the person asked to see it)

The browser of a linked computer
  "status" also lists "T-Agent Browser on <computer>" for linked computers. --browser <id> sends a command there;
  the person can also choose it in Settings > Apps and plugins > Browser extension > Agent sessions use. It works
  only when the person turned on "Other computers" on that computer, on its own settings page. You use the tabs you
  open there. A question about a risky action shows on your computer's T-Agent pages and in that browser; the first
  answer wins. Not yet across computers: upload, download, record (and open --record), workflow run. When it cannot
  be reached or is not allowed, commands fail and are never sent to another browser: tell the person.

Which tab a command uses (--tab T)
  --tab T picks a tab by its number from "tabs". Without it a command uses the tab this terminal used last (each
  terminal has its own), else the person's active tab when it may be used (a handed one), else the only T-Agent tab
  there is. With several T-Agent tabs and none used yet: TAB_AMBIGUOUS, pass --tab. When a command without --tab
  goes to another tab than your previous command used, tcli prints one line on stderr, "Using tab 12 · <url>": read
  it, and pass --tab from then on if it is not the tab you meant.

Focus and lifetime
  - open puts the tab behind the person's windows. No command needs the tab to be active first (shot, snapshot and
    the others work on a background tab), so nothing you do takes their focus.
  - Your tabs close by themselves 2 minutes after your turn ends (if you did not use them since), when your terminal
    closes, or after 30 minutes unused. Use open --keep for a page the person should find afterwards.
  - The person cannot take a tab away from you by using it: a tab you control (one you opened, or one they handed
    over) carries a cover that keeps their clicks, keys and scrolling from reaching the page while you work, and
    showing the page is not a release. Your own commands (click, type, press, scroll, shot, eval) work as always.
    The tab becomes theirs only when they press "Take control" on the cover, or drag the tab out of the T-Agent
    group (or press Take back in the side panel). Then you can no longer use it (TAB_RELEASED, which says how and
    when; TAB_NOT_ALLOWED and the old automatic release with an extension before 1.6.0: "status" says so). "tabs"
    lists the tabs let go of in the last 10 minutes. Open the page again (the login is shared), or ask them to hand
    that tab over.
  - If Chrome replaces a tab's number (a prerendered page, a discarded tab coming back), T-Agent follows it: the tab
    stays yours under its new number. Take it from "tabs" when --tab says TAB_NOT_FOUND.
  - Close the tabs you opened when you are done; the rest close by themselves.
`;

const ACTIONS = `tcli browser help actions: acting on a page

Targets
  A <target> is e12 (a ref from the last snapshot; best), css:<selector>, text:<visible text> (the first match) or
  x,y (viewport pixels). The snapshot includes open shadow DOM and same-origin iframes (marked "(in frame)" and
  "(in shadow DOM)"); their refs work like any other. An element keeps its ref while it stays in the page; a
  navigation starts again at e1. REF_NOT_FOUND: take a new snapshot.

Commands
  click <target>           --right --middle --double --modifiers Shift,Meta (or --button left|right|middle, --count N)
                           click x,y --expect-text T: clicks only when the text at that point contains T (any case),
                           else EXPECT_MISMATCH says what is there and nothing is clicked. The answer names the
                           element that was at the point when the mouse went down.
  type <target> <text>     --clear empties the field first; --submit submits it; --keys sends one key press per
                           character (a line break is Enter; Chinese and other characters that no key makes go as
                           an input-method composition). Without --keys the text is inserted at once.
  type --focused <text>    writes to the element that has the focus now (also inside a same-origin iframe), without
                           focusing a target first; use it for a custom editor that keeps its own caret: click into
                           it, then type --focused --keys <text>. "type <text>" with one argument is the same.
  press <key>              Enter, Tab, Escape, ArrowDown, a ... --modifiers Shift,Meta. A real key event with its
                           code and text; on a Mac the editing shortcuts (Meta+A, Meta+Z, Meta+Shift+Z, Meta+C, X, V)
                           do their editing too. A key press and --keys use the debugger (Chrome's yellow bar).
  paste --text T | --html H | --file F [--target T]
                           sends a paste event whose clipboard data holds text/plain and/or text/html to the focused
                           element (or --target; also inside a same-origin iframe). --file is text, or html for
                           .html. It answers whether the page handled it (preventDefault); the browser's own paste
                           does not run for such an event, so a plain field takes the text with type instead.
  hover <target>
  scroll [target]          --dy N (600) --dx N
  select <target> <value...>      choose an option of a select
  fill <target>=<value>...        several fields at once: text, select (value or label), checkbox and radio
                           (true|false), date (2026-01-31), time (09:30); at most 100 fields. The first "=" outside
                           [...] and quotes splits (css:input[name=email]=a@b.c works).
    --json '{"e3":"Ann"}'  the fields as JSON (also --fields; then --json is the output format)
  check <target> [--off]   tick (or untick) a checkbox or radio
  drag <target> <to>       to a target or x,y; --steps N (10, at most 100); --html5 | --mouse force the kind of drag
  upload <target> <file...>       files for an input type=file (at most 20, 100 MiB each). Send only files the
                           person named or you made for this task; T-Agent refuses credentials (SSH keys, .env
                           files) and files over 100 MiB
  wait                     until one of --selector S | --text T | --url U | --idle MS (network idle), with
                           --timeout MS. Wait instead of sleeping. --text and --selector look where snapshot
                           does (shadow DOM, same-origin iframes); the text matches with whitespace collapsed.
    --idle MS              no network activity for MS. Not activity: WebSocket, event streams and a request open
                           for more than 10 s (long polling). --idle-ignore RE leaves out requests whose URL
                           matches (analytics, polling); --idle-long MS changes the 10 s (0: every request counts).
                           A timeout names the requests that were open.
  dialog [status]          is an alert / confirm / prompt blocking the page?
  dialog accept [--text T] answer it (--text answers a prompt); dialog dismiss closes it

After an action
  Take a new snapshot after anything that changes the page (a click that opens a dialog, a navigation, a submit);
  snapshot --diff shows only what changed. ELEMENT_NOT_INTERACTABLE: the element is hidden, disabled or covered:
  scroll to it, close the dialog in front of it, or choose another element.

Page dialogs (alert, confirm, prompt, "leave this page?")
  While network capture, a recording, shot or wait --idle runs, dialogs are answered for you: an alert and "leave"
  are accepted, a confirm and a prompt are dismissed. Each one is printed on stderr, as
  dialog: confirm "Delete all?" (dismissed). If you needed to agree to a confirm, tell the person and let them do
  that step. Otherwise a dialog blocks the page and commands time out: dialog says whether one is open. Accepting a
  confirm agrees to something for the person: ask them first, as for any change.

Ask first
  click, type, paste, select, fill, check, drag and upload act as the person. Ask before anything that sends, posts, buys,
  pays, books, deletes, changes settings or accepts terms.
`;

const READ = `tcli browser help read: reading a page

  snapshot                 one line per element: e12 button "Sign in"
    --text | --html        the readable text, or HTML (large: prefer text or --selector)
    --selector S           only inside S
    --filter interactive   only what you can click or type in
    --diff                 only what was added (+), removed (-) or changed (~) since the last snapshot
    --max-bytes N          size limit (200000); a cut answer says so: narrow it with --selector
    *focused               after a line: the element that has the focus (also inside a same-origin iframe); a line
                           "caret in e5 "text start"@12" (or "selection ...@3-9") says where the caret sits in its
                           text. An extension older than 1.3.0 marks nothing.
  query <selector>         the elements matching a CSS selector; --all [--limit N] gives every match (50)
  eval <js>                run JavaScript in the page (--file f.js; --no-await does not await a promise). The
                           value is cut at 1 MiB.
    --arg '<json>'         then the script (file or <js>) is a function, such as (arg) => { ... }, called with the
                           parsed JSON; its return value is the result. Bad JSON or a script that is no function
                           fails before anything is sent. Without --arg the script runs as it is.
  shot [-o file.png]       a screenshot; the tab need not be active. -o - writes to stdout. An existing file
                           needs --force.
    --full                 the whole page
    --selector S           one element: a CSS selector, or a ref such as e12 (--target T: the same, with css:S)
    --jpeg | --format F  --quality N
    --clip x,y,w,h         a part of the viewport, in CSS pixels (--zoom: the same; one not inside the viewport is an
                           error). Default scale 2.
    --scale N              the size of the picture in CSS pixels per pixel, 0.1 to 4. Without --clip or --selector
                           it is the viewport: --scale 1 makes a picture whose pixels are CSS pixels (a viewport
                           shot is otherwise at the device pixel ratio, 2 on a Retina screen), so a place (px,py)
                           in it is click px,py. For a part, shot prints where it lies: click x,y = x + px/scale.
    --annotate             the refs of the last snapshot drawn on it (take a snapshot first)
  console                  console lines and uncaught errors. They are collected while net capture or a recording
                           runs, and for uncaught errors.
    --level error,warn,log,info,debug,dialog  --pattern RE (any case)  --since MS (the last MS milliseconds, or an
    epoch time)  --limit N

Working loop
  1. snapshot, then act on refs. 2. After a change, snapshot again (--diff). 3. When content loads late, wait
  (--text, --selector, --idle 1000) instead of sleeping. 4. Prefer snapshot --text or --selector over --html; use
  shot when the layout matters or the person wants to see it.
`;

const NETWORK = `tcli browser help network: requests, fetch, and finding a site's API

Capture (uses Chrome's debugger: a yellow "debugging" bar shows while it runs)
  net start                start capturing: --filter U (URL text) --type XHR,Fetch --no-bodies --max-body N
  net list                 r7 GET 200 XHR 2.0 KB 31ms https://...   --filter U --type T --since MS --limit N
  net get <req_id>         one request in full (headers and body, secrets redacted)
    --raw                  the real secret values (help secrets)
    --no-body | --body-out file
  net stop
  DEBUGGER_BUSY: DevTools is open on that tab; ask the person to close it. NOT_CAPTURING: net start first.

Fetch inside the page (the page's cookies are sent)
  fetch <url>              -X M  -H 'K: V' (repeat)  -d body  --raw  --no-credentials  --body-out file
                           Status and headers first, then the body. -d without -X means POST.

Finding a site's API
  Capture or record (help record) while you, or the person, do the task once in the page. Read the XHR and Fetch
  requests: their URLs, methods, parameters and response shapes are the site's API. Read a request's shape (method,
  URL template, which parameters) rather than its exact values. Then call it with fetch from the page, which carries
  the person's cookies, instead of clicking through the page again. Write what you learnt into the site entry
  (help site).
`;

const RECORD = `tcli browser help record: recordings and reading them

A recording keeps clicks, input, navigation, network and DOM changes. It is kept in T-Agent for 14 days. Actions of
your own commands have source "agent"; the person's have source "user".
The person's keyboard is kept too, also inside same-origin iframes (an online editor's input frame, also one added
later): keys (key, code, modifiers), typed text (an input item with text and editable: true; a run of characters is one
item), text an input method committed (composition: true), and pastes (kind paste, with its text). Passwords and fields
named like a secret are never kept. Frames of another origin are outside the recording. Extension 1.4.0 or newer.

Start and stop
  open <url> --record      record from the first load (the page recorder starts before the page loads, so there
                           is no reload and no request is loaded twice); prints the tab and the recording id.
                           It opens a NEW Chrome window IN FRONT, for the person to use the page while it records:
                           tell them it is there and what to do in it. --background opens the window behind
                           (when you record only your own actions). A later open without --record goes to
                           T-Agent's usual window behind. After the recording a tab the person used stays theirs;
                           an unused one closes like your other tabs, with its window.
  record start             on a tab that is already open: records from now on (no new window)
  record mark "<text>"     add a line to the running recording of the terminal's tab (--tab T): "Open the menu",
                           one line, at most 200 characters. Mark the steps while you teach or watch a task; the
                           person can also press "Mark this step" in the side panel. A mark is an item of kind mark
                           (record items --kind mark); workflow make starts a new step at each mark and uses its text
                           as the title of that step. Extension 1.4.0 or newer.
  record stop [id]         record list | record show <id>
  record rm <id> --yes     delete one for good (ask first, as for any delete)
  Options of record start and open --record:
    --no-network --no-dom --no-bodies
    --types T              bodies only for these resource types, e.g. XHR,Fetch,Document (--type is the same)
    --drop-other-types     and no items for the other types (needs --types)
    --max-body N           cut bodies at N bytes (body_truncated: true, body_bytes = the size before the cut)
    --frames               a small picture after each of your actions and after each click, form submit and page
                           change of the person, and when a menu, listbox or dialog appears (at most 200 by default,
                           one per 400 ms for menus; --max-frames N, up to 500); password and other
                           secret fields are painted black first, and a picture that cannot be masked is skipped
  Keep recordings small: scripts and styles are most of the size. With --types the other requests stay in the
  recording without bodies (body_omitted: "type").
  A recording follows the windows the page opens: popups (sign-in, payment), target="_blank" links and new tabs join
  it (at most 10 tabs). Each item has tab; the first item of an opened tab is
  { "kind": "tab", "action": "opened", "tab", "opener", "url" }. Use --tab T to read one tab.
  "The page recorder was not confirmed": tell the person to wait a moment before acting; a recorder item
  (--kind recorder) shows from when each page was covered, and what the person did before is not in the recording.
  UNKNOWN_METHOD for one of these options: the extension is older; ask the person to reload it in chrome://extensions.

Reading one (never read a whole recording: it is large; ask for the part you need)
  record requests <id>     one line per request with its response: r7 POST 201 Fetch 1.2 KB 31ms https://...
    --url U | /regex/i  --status 4xx,5xx  --type XHR,Fetch  --tab T  --limit N  --offset N
    --all                  keep static files (Script, Stylesheet, Image, Font, Media), which are left out
    --decode               read each request body as fields and values: a form (application/x-www-form-urlencoded)
                           or JSON body is parsed, and so is a field that is itself a JSON string (up to 4 levels).
                           Under each line, and in --json as request.post_data_decoded next to post_data. Each
                           long string is cut at --max-body N bytes (2000 by default). A body that cannot be parsed stays as it is.
    --json | -o file       JSON lines with headers and bodies (secrets redacted)
    "(no response)": the recording ended first; "(request not recorded)": it started before the recording.
  record items <id>        every item as JSON lines (-o file.jsonl to save)
    --kind K               net (request, response, ws), tab, click, input, change, submit, key, paste, mark, nav,
                           dom, console, recorder, frame ... (comma list)
    --type T  --source agent|user  --tab T  --url U | /regex/i  --status S (200, 4xx, 400-499)  --limit N  --offset N
  Which to use: record requests for the APIs of a site; record items --kind click,input,submit,nav (--source user for
  what the person did) for the steps of an action; --kind dom,console for what the page showed or complained about.
  A click or input item has nearest: the closest meaningful element (tag, role, aria_label, title, alt, name, text,
  selector). A dom item lists in appeared the dialogs, menus (menu, listbox, menu items), alerts, toasts, headings,
  buttons and links that showed up (texts redacted, at most 20); summary.text counts changes of text.
  An input of an editor has editable: true and text (what was typed); target.frame says which iframe (url, selector).
  record export <id> --html file.html     a replay page of a recording made with --frames: every picture, each step
                           and its time, Previous / Next and the arrow keys; works offline. Share it only with the
                           person. There is no GIF export. --force replaces an existing file.
`;

const DOWNLOADS = `tcli browser help downloads: files a page makes the browser download

Downloads (files your actions made the browser download, kept for your session only; a download the person starts
is never listed)
  download wait            until the newest one is done, then: Downloaded q3.pdf (209 KB) · d_17. "Still
                           downloading": run it again. --tab T, --timeout MS (at most 110000; default 30000)
  download list            one line per download and its state
  download get <id>        copy the finished file into your working folder (the downloaded name, or -o file)
    --force                replace an existing file

When a click starts a download the browser saves the file in its own download folder. Wait for it with download
wait, then copy it with download get. A download of your session can wait for the person to allow it in the T-Agent
side panel; a refused one is failed with ACTION_DENIED (or ACTION_TIMEOUT when the question expired). get refuses to
overwrite an existing file unless you add --force, and T-Agent does not hand over files that look like credentials.
DOWNLOAD_NOT_FOUND: download list. DOWNLOAD_NOT_READY (still in progress, or failed): download wait, then get again.
`;

const PANEL = `tcli browser help panel: pages the person hands over, sites, Stop and Take back (extension 1.2.0)

  In the T-Agent side panel of Chrome the person hands a page to ONE session and to one site. A handed page is for
  your session and for the site it was on when it was handed; the person sees your steps there and can press Stop at
  any time. A page handed to another session answers TAB_HANDED_TO_OTHER (exit 2).
  - A move to another site pauses the page and asks the person (the "crossing"). Until they decide, commands answer
    SITE_NOT_ALLOWED (exit 2). Do not retry in a loop and do not look for another way in (another tab, a script, a
    direct request): tell the person and wait.
  - Stop ends your work in that tab: commands answer STOPPED_BY_USER (exit 1) until the person resumes. A running
    command stops at its next checkpoint. Take back releases the tab to the person.
  - A risky action waits for the person for up to 5 minutes: send, delete, pay, submit, upload, a request that is
    not GET, typing into a password, card or code field, accepting a page dialog, a download; on a handed page
    also eval.
    While it waits tcli prints "Waiting for the person to allow ... (4:58 left)..." on stderr, and the command
    simply takes longer: let it wait, do not send it again.
  - ACTION_DENIED (exit 2) and ACTION_TIMEOUT (exit 1): it was not done. Say what you wanted and why; do not look
    for another way to the same result.
  - WAITING_FOR_USER (exit 1): another command of yours is waiting for the person on that tab; send nothing more to
    it until it has answered.
  - TARGET_CHANGED (exit 1): the page changed while the person decided; take a new snapshot, then decide again.
  - Do not move work to a tab of your own to avoid a question.
  What to do: stop, say what you wanted to do, ask what next. Never retry around it.
  - TAB_HANDED_TO_OTHER: use a tab of your own (open <url>) or ask the person to hand the page to your session.
  A page script or a request that already started finishes after a Stop. close on a handed tab only releases it.
`;

const SECRETS = `tcli browser help secrets: redaction and the real values

  - Cookies, Authorization headers, tokens, passwords, API keys and similar values are shown as <redacted:N> (N is
    the length) everywhere: in net, fetch and recordings. That is on purpose.
  - --raw (on net get and fetch) shows the real values, to you only; T-Agent never stores them. Use it only when the
    task cannot be done without the real value. Never print raw values back to the person, and never write them into
    files, notes, code, commits, site entries or anything that leaves this conversation.
  - Do not type passwords or payment details unless the person gave them to you for this exact step. A login, a
    CAPTCHA or a two-factor prompt goes to the person: ask them to complete it in Chrome (activate the tab), then go
    on. Once they used the tab it is theirs: open the page again in a new tab (the login is shared) or ask them to hand
    that tab over.
  - Never read the browser's saved passwords, and never send the person's data to another site.
  - Recording pictures (--frames) paint password and other secret fields black before the picture is taken.
`;

const SITE = `tcli browser help site: writing down what you learnt (the site entry)

The site library keeps one entry per website, shared across the person's linked devices. Explore with tcli browser,
then write what you learnt with tcli site, so the next session does not start from zero. tcli site help lists the
commands; tcli site schema prints every field, its type and limits.

Workflow
  1. Look first: site list | site show <host> | site search "download invoice". If an entry describes the action,
     follow its steps with tcli browser instead of exploring again. If it is wrong or incomplete, explore and update.
  2. Explore (help read, network, record). Use record requests for the apis and record items --kind ... for the actions.
  3. Write the entry yourself, from what you saw: short, honest, verified. It is not a dump of the recording. Put the
     recording_id in sources so the next session can check. One host per entry (github.com, not a full URL; the host
     is lowercased and loses a leading www.).
  An entry has: title, summary (Markdown), pages [{ pattern, purpose }], actions [{ name, description, steps,
  selectors }], apis [{ name, method, url (a template with {param}), description, auth, params, request_example,
  response_shape }], notes, sources.
  site save <host> --file x.json     replace the entry (x.json is the whole entry; any other file is its summary)
  site edit <host> title="GitHub" notes="..."   change simple fields; --file more.json merges a partial
  site rm <host> --yes               delete (ask first)
  A save that is not valid fails with exit 1 and lists every problem at once ("field: problem"): fix them all, then
  save once more. Example:
    { "title": "GitHub", "summary": "# GitHub\\nCode hosting.",
      "pages": [{ "pattern": "https://github.com/{owner}/{repo}", "purpose": "A repository" }],
      "actions": [{ "name": "search repositories", "description": "Search the whole site",
        "steps": ["tcli browser open https://github.com", "tcli browser type css:#query-builder-test \\"QUERY\\" --submit"] }],
      "apis": [{ "name": "list repos", "method": "GET", "url": "https://api.github.com/users/{user}/repos",
        "auth": "page cookies", "description": "The user's public repositories" }] }

Never store real secrets
  The library is documentation shared across devices. No tokens, cookies, session IDs, API keys, passwords or
  Authorization values in an entry: describe the auth instead ("page cookies", "header X-Api-Key (the person's own
  key, not stored)"). In request_example and response_shape replace any token-like value with a placeholder such as
  <TOKEN>. The server refuses a value that still looks like a token (SITE_HAS_SECRET): find the value named in the
  message, replace it, save again. Do not try to get around it.
  Other errors: INVALID_SITE and SITE_TOO_LARGE list every problem (exit 1); a missing entry is exit 3.
`;

const WORKFLOW = `tcli browser help workflow: run again what was recorded

A workflow is a recorded task kept as numbered steps (go, click, type, select, check, press, wait, manual) with named
inputs. It is shared by the person's linked devices. A run is your own commands: the side panel, Stop, the site
question and the person's questions all apply to every step. A workflow holds no secret and no permission.

Make and keep
  workflow make <recording id> --name N   steps from a recording (record start ... record stop; help record)
    --description D        a sentence for people
    --source user|agent|all   whose actions to use (all)
    --dry-run              show what would be made, save nothing
  A mark of the recording (record mark) starts a new step and its text is that step's title (shown as [title] in the
  step list). A recording with clicks and a request that saves something (or changed text) but no typing, key or paste
  gives the warning "the replay will click but will not type text": it is printed, kept with the workflow and shown by
  workflow show. Typing into an editor is a type step that adds to the text and does not clear the field first.
  workflow list [--site S]   one line per workflow
  workflow show <id>       the steps in words, the inputs, the last runs; --json is the stored document
  workflow save <file.json>   save a document (an id that exists replaces it); workflow schema prints the format
  workflow rm <id> --yes   delete it on every linked device (ask the person first)
  workflow runs <id>       the last runs: when, where, the result
  After make: tell the person what it does and what its inputs are. Never put a secret into a workflow or a --var: a
  password field becomes a manual step the person does (WORKFLOW_HAS_SECRET).

Run
  workflow run <id>        opens a new tab at the first address and runs every step; one line per step
    --var name=value       an input (repeat it); an input without a default must be given (WORKFLOW_VAR_MISSING)
    --vars file.json       the inputs as an object of name: value
    --dry-run              look for every step's element and act on nothing (give --tab to look on that page)
    --from N, --until N    run only these steps
    --tab T                use this tab (one you may use) instead of opening a new one
    --keep                 keep the new tab open afterwards
    --timeout MS           how long each step may take (8000)
  Before the first run of a new workflow use --dry-run. A step finds its element by what the page shows (name, role,
  place); it never guesses: no match, several matches or only a position (for a click) stop the run.
  Done: exit 0 and "Done: 7 steps in 21 s (run wr_...)". --json prints one object (steps, failed, page, remaining).

When a run stops
  The last step line says FAILED, then come the page as it is (address, title, the first elements with their refs),
  "Left to do" and the command to continue (--from N --tab T). The error line names the cause: WORKFLOW_TARGET_NOT_FOUND,
  WORKFLOW_TARGET_AMBIGUOUS, WORKFLOW_TARGET_UNSURE, WORKFLOW_PAGE_CHANGED, WORKFLOW_WAIT_TIMEOUT, WORKFLOW_NEEDS_PERSON, or
  the code of the command that failed (help errors).
  - Read the page. Finish the steps left by hand only when you are sure what they mean, then tell the person what changed.
  - The person's Stop, No or silence (STOPPED_BY_USER, ACTION_DENIED, ACTION_TIMEOUT, SITE_NOT_ALLOWED): stop, say what you
    wanted to do and wait. Do not look for another way to the same result.
  - A manual step (a code, a password): ask the person to do it in the page, then continue with --from <next step>.
  - Offer to fix the workflow: workflow show <id> --json > w.json, edit the step, workflow save w.json.
  Do not make a scheduled task for a workflow unless the person asks (the Run dialog has Copy run prompt for T-Attention).
`;

const TOPIC_LIST = [
  ['tabs', 'which tabs you may use, open / close / go, focus and lifetime', TABS],
  ['actions', 'click, type, press, paste, select, fill, check, drag, upload, wait, dialogs, targets and refs', ACTIONS],
  ['read', 'snapshot, query, eval, shot, console, the working loop', READ],
  ['network', 'net capture, fetch in the page, finding a site\'s API', NETWORK],
  ['record', 'recordings: start, options, reading them, export', RECORD],
  ['downloads', 'files a page makes the browser download', DOWNLOADS],
  ['workflow', 'run again what was recorded: make, run, dry run, when a step fails', WORKFLOW],
  ['panel', 'pages the person hands over, sites, Stop, Take back', PANEL],
  ['secrets', 'redaction, --raw, passwords and logins', SECRETS],
  ['errors', 'every error code with its meaning, exit code and next step', null],
  ['site', 'the site entry workflow (tcli site)', SITE],
];

// code -> [exit code or null, meaning]. The exit code of an extension code follows its HTTP status (EXTENSION_STATUS in services/browser-bridge.js; 403 is
// 2, 404 is 3, other 4xx are 1, 5xx are 4); test/tcli-browser-help.test.js checks the exit codes against it. A code without a line here still gets its hint.
const MEANINGS = {
  BROWSER_NOT_CONNECTED: [4, 'No paired Chrome is connected'],
  BROWSER_TIMEOUT: [4, 'The browser did not answer in time'],
  BROWSER_NOT_FOUND: [3, 'No paired browser has that id (--browser)'],
  METHOD_NOT_ALLOWED: [1, 'This T-Agent does not know the command'],
  UNKNOWN_METHOD: [1, 'The extension is older than this command'],
  EXTENSION_ERROR: [4, 'The extension failed in a way it has no name for'],
  PAIR_CODE_INVALID: [1, 'The pairing code is wrong, used or expired'],
  INVALID_NAME: [1, 'The browser name is not valid'],
  TOO_MANY_BROWSERS: [1, 'The limit of paired browsers is reached'],
  TAB_NOT_ALLOWED: [2, 'Not a T-Agent tab (help tabs)'],
  TAB_NOT_SCRIPTABLE: [2, 'chrome:// pages, the Chrome Web Store and extension pages cannot be driven'],
  TAB_NOT_FOUND: [3, 'The tab number is gone'],
  TAB_RELEASED: [1, 'The person took control of this tab (or used it), so T-Agent let go of it (help tabs)'],
  TAB_AMBIGUOUS: [1, 'Several T-Agent tabs are open and no tab was named'],
  TAB_NOT_CLOSED: [1, 'The page stayed open after close (it may ask to confirm leaving)'],
  REF_NOT_FOUND: [3, 'The ref is stale: the page changed since the last snapshot'],
  ELEMENT_NOT_FOUND: [3, 'Nothing matches the target'],
  ELEMENT_NOT_INTERACTABLE: [1, 'The element is hidden, disabled, covered or not editable'],
  REQUEST_NOT_FOUND: [3, 'No captured request has that req_id'],
  DEBUGGER_BUSY: [1, 'DevTools (or another debugger) is open on this tab'],
  NO_DIALOG: [1, 'No JavaScript dialog is open on this tab'],
  NOT_CAPTURING: [1, 'Nothing is capturing on this tab'],
  BAD_PARAMS: [1, 'The command was given options it cannot use'],
  EVAL_FAILED: [1, 'The page script threw, or the request failed'],
  TIMEOUT: [4, 'The page did not get there in time'],
  INTERNAL: [4, 'The extension failed inside'],
  TAB_HANDED_TO_OTHER: [2, 'The person handed this page to another session (help panel)'],
  SITE_NOT_ALLOWED: [2, 'The page went to a site the handover does not cover: the person decides in the side panel'],
  STOPPED_BY_USER: [1, 'The person pressed Stop for your session'],
  ACTION_DENIED: [2, 'The person did not allow the risky action (help panel)'],
  ACTION_TIMEOUT: [1, 'The person did not answer in 5 minutes; nothing was done (help panel)'],
  WAITING_FOR_USER: [1, 'A question to the person is open for this tab'],
  TARGET_CHANGED: [1, 'The page changed while the person was deciding; nothing was done'],
  EXPECT_MISMATCH: [1, 'click x,y --expect-text: the text at that point is another; nothing was clicked'],
  UNSUPPORTED: [null, 'The side panel\'s own message when this T-Agent is older than the extension'],
  DOWNLOAD_NOT_FOUND: [3, 'No such download of your session'],
  DOWNLOAD_NOT_READY: [1, 'The download is not complete (still in progress, or it failed)'],
  BAD_RECORDING_ID: [1, 'Not a recording id'],
  RECORDING_NOT_FOUND: [3, 'No such recording (they are kept 14 days)'],
  BAD_ITEMS: [1, 'The extension sent a broken batch'],
  FRAME_NOT_FOUND: [3, 'The recording picture is gone'],
  BAD_FILTER: [1, 'A filter value of record items or record requests is not valid'],
  TCLI_AUTH_REQUIRED: [2, 'tcli was not run in a T-Agent terminal'],
  TCLI_AUTH_INVALID: [2, 'The terminal token is not valid, or its terminal was deleted'],
  TCLI_GRANT_INVALID: [2, 'The scheduled script\'s authorization (TA_SCHEDULE_TOKEN) is not known here'],
  TCLI_GRANT_REVOKED: [2, 'The scheduled task\'s authorization was revoked (the message says why)'],
  TCLI_GRANT_SCOPE: [2, 'The scheduled task is not allowed to use this part of tcli'],
  UNKNOWN_ROUTE: [3, 'This T-Agent is older than tcli'],
  WAIT_NOT_FOUND: [3, 'No such waiting command of this terminal'],
  TOO_LARGE: [1, 'The request was too large'],
  BAD_JSON: [1, 'T-Agent could not read the request'],
  INTERNAL_ERROR: [4, 'T-Agent failed'],
  NETWORK: [4, 'T-Agent cannot be reached'],
  WORKFLOW_NOT_FOUND: [3, 'No workflow has that id'],
  BAD_WORKFLOW_ID: [1, 'Not a workflow id'],
  INVALID_WORKFLOW: [1, 'The workflow document is not valid'],
  WORKFLOW_TOO_LARGE: [1, 'The workflow is over a size limit'],
  WORKFLOW_HAS_SECRET: [1, 'A value looks like a token or password'],
  WORKFLOW_LIMIT: [1, 'The limit of workflows is reached'],
  WORKFLOW_RECORDING_EMPTY: [1, 'The recording has no usable action'],
  WORKFLOW_VAR_MISSING: [1, 'An input without a default was not given'],
  WORKFLOW_TARGET_NOT_FOUND: [3, 'A step\'s element is not on the page'],
  WORKFLOW_TARGET_AMBIGUOUS: [1, 'Several elements match a step'],
  WORKFLOW_TARGET_UNSURE: [1, 'A step\'s element matches by position only'],
  WORKFLOW_PAGE_CHANGED: [1, 'The page is not where a step should lead'],
  WORKFLOW_WAIT_TIMEOUT: [1, 'A wait step did not come true'],
  WORKFLOW_NEEDS_PERSON: [1, 'A step only the person may do'],
  WORKFLOW_RUN_NOT_FOUND: [3, 'The run record is not this terminal\'s'],
};

function errorsText() {
  const lines = [
    'tcli browser help errors: every error code, what it means and the next step',
    '',
    'An error prints "tcli: <message> (<CODE>)" and, for a known code, a "hint:" line with the next step (hint in the',
    '--json error). Follow the hint first. The lines below are the same table.',
    'Exit codes: 0 done; 1 wrong usage, or refused (see the code); 2 not in a T-Agent terminal, or the tab or site is',
    'not yours; 3 not found (gone or stale: list again or take a new snapshot); 4 the server, the browser or the',
    'network failed.',
    '',
  ];
  for (const [code, hint] of Object.entries(HINTS)) {
    const [exit, meaning] = MEANINGS[code] || [null, ''];
    lines.push(`${code}${exit === null ? '' : ` (exit ${exit})`}${meaning ? `: ${meaning}` : ''}`, `    ${hint}`);
  }
  return `${lines.join('\n')}\n`;
}

const TOPICS = Object.fromEntries(TOPIC_LIST.map(([name, summary, text]) => [name, { summary, text: text === null ? errorsText() : text }]));
const TOPIC_NAMES = TOPIC_LIST.map(([name]) => name);

// The topic list of the summary: one line per topic.
const topicLines = () => TOPIC_LIST.map(([name, summary]) => `  ${name.padEnd(10)} ${summary}`).join('\n');

module.exports = { TOPICS, TOPIC_NAMES, MEANINGS, topicLines };
