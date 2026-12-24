'use strict';
// `tcli proto ...`: design UI prototypes from a T-Agent terminal and read the person's comments on them, through the relay /api/tcli/prototypes
// (routes/tcli-prototype.js), which is the page's own prototype API behind the terminal credential. Wired into scripts/tcli.js with one GROUPS.proto line; it gets
// the shared helpers from there. Node built-ins only (`shot` loads Playwright from this install when it is there). The folder rules and the sandboxed document are
// lib/prototype-doc.js, shared with the page. See "Prototypes (tcli proto)" in docs/design/prototypes.md and docs/design/tcli.md.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const doc = require('../lib/prototype-doc');
const compare = require('../lib/prototype-diff');
const { appFirstLink } = require('../lib/app-first-link');
const { describeAnchor } = require('../lib/prototype-anchor');

const ID = /pr-[a-z0-9]{10}/;
const FOLDER_FILES = /^(?:[^/\\]+\.html?|style\.css|screens\.json)$/i;

const HELP = `tcli proto: design UI prototypes for the user
(the Prototypes page shows them; the user
comments on them there, and you improve them)

Usage: tcli proto <command> [options]

A <prototype> is its id (pr-xxxxxxxxxx) or a link
tcli proto prints (the app link or the page link).

Design
  new --title T          a new, empty prototype
    --device phone|tablet|desktop   (default phone)
    --description D      prints the id and the link
  push <prototype> --dir <folder>
                         every *.html file is a screen
    --message M          what changed (in the history)
    --start <screen>     the first screen
    A push is a new version and replaces ALL
    screens; the comments stay.
  pull <prototype> --dir <folder>
    --version N          write the screens to edit
  shot <prototype>       a PNG of a screen: look at
    --screen S --device D --out file.png
                         your own design
    --comment 3 | 3,5 | all
                         look at a comment: the screen
                         as it was at the tap, its place
                         ringed (all: the open ones)
    --version N | latest another version (a comment:
                         the one it was made on)
  open <prototype> [--screen S]   print the link
    --web                the plain page address (the
                         link opens the T-Agent app
                         on an Android phone, else the
                         page; --web never does)
                         Tapped in a terminal here,
                         either opens in the page.

History
  versions <prototype>   the kept versions (newest 30)
  diff <prototype> <a> <b>
                         what changed from version a to
                         version b (a number, or latest):
                         screens added / removed / changed,
                         and a short diff of each changed
                         screen
    --lines N            diff lines per screen (60)
  restore <prototype> <n>
                         push version n again as a new
                         version ("Restored version n")

Comments
  comments <prototype>   the user's comments, and what
                         each one is about
    --open (default) | --all
  reply <prototype> <comment> --text T
  resolve <prototype> <comment> [--note T]

Other
  list                   one line per prototype
  show <prototype>       screens, versions, comments
  rm <prototype> --yes   delete it for good

  --json                 print the JSON answer

Read before designing: tcli proto help author
Other topics: folder, comments (tcli proto help <topic>).
Ask the user before rm: it deletes for good.

Exit codes: 0 ok, 1 usage or refused, 2 not in a
T-Agent terminal, 3 not found, 4 server, network
or main engine offline (shot: no browser on this
engine).
`;

const TOPICS = {
  author: `tcli proto help author: how to design a good prototype

A prototype is a set of screens (HTML pages) and one
shared style.css. The user looks at it on the
Prototypes page, in a phone, tablet or desktop frame,
taps through it and leaves comments on the screens.

Sizes (CSS pixels): phone 390 x 844, tablet 820 x 1180,
desktop 1440 x 900. Design for the one you chose with
--device; the user can rotate a phone or tablet.

Build
  1. tcli proto new --title "Checkout" --device phone
  2. Write a folder: home.html, cart.html, style.css
     (one file is one screen; the file name is its id).
  3. tcli proto push <id> --dir <folder> --message "first draft"
  4. tcli proto shot <id> --screen cart  and LOOK at the
     picture for every screen; fix what is wrong first.
  5. Give the user the link that new / open prints.

Rules
  - Link screens with data-go: <button data-go="cart">
    Cart</button> or <a href="#go:cart">. Any element
    works. data-back goes one step back. Every other
    link does nothing; there are no page loads.
  - No network at all: no fetch, no CDN, no web fonts, no
    external images. Images only as data: URLs (inline
    SVG is best). A font only as a data: URL, or use
    system-ui. No forms that send, no localStorage.
  - Keep the shared css in style.css (colours as CSS
    variables, spacing, type scale); screens keep only
    what is special to them. Do not repeat it per screen.
  - Real content, not "Lorem ipsum": real labels, names,
    numbers and error texts. Show the states that
    matter (empty, filled, error) as screens of their own.
  - data-name and data-locked are marks of the page's
    editor: keep them. Set data-name="Top bar" to name a
    part in its layers list.
  - Small JavaScript is fine for tabs and toggles. It
    runs inside a sandbox and cannot reach the page.
  - Touch targets at least 44px on a phone. One <title>
    per screen: it becomes the screen's name.
  - Limits: a screen 300 KB, style.css 200 KB, 40
    screens, 4 MB all together.

Improve after comments
  tcli proto comments <id> --open, then pull, edit, push
  with a --message that answers them, then reply to or
  resolve each comment (tcli proto help comments).
`,
  folder: `tcli proto help folder: the folder push and pull use

  <folder>/home.html        a screen; the id is home
  <folder>/style.css        shared css (optional)
  <folder>/screens.json     order and names (optional)

screens.json: { "start": "home", "screens": [
  { "id": "home", "name": "Home" }, { "id": "cart", "name": "Cart" } ] }
Without it the screens go in file name order and a
screen is named by its <title>, else by its id. Screens
not listed go after the listed ones.

A file name makes the id: lower case, letters, digits,
- and _ (Settings Page.html is settings-page). Folders
inside are not read. Push replaces all screens of the
prototype, so keep the screens you still want in the
folder (pull first to get them). The last 30 versions
are kept; pull --version N reads an older one.

History: tcli proto versions <id> lists them,
tcli proto diff <id> 3 5 shows what changed between two
(latest is the newest), tcli proto restore <id> 3 makes
version 3 the newest again as a new version.
`,
  comments: `tcli proto help comments: working with the user's comments

  tcli proto comments <id> --open       what is left to do
  tcli proto comments <id> --all --json  everything

Each comment has a number (#3), the screen, the place on
it (x and y as a percentage of the screen), the device
and version it was left on, the text, and its replies.
Below it is what was tapped:
  on <button.primary> "Pay"  at <path>
                      the element, its text, a CSS path
  the words tapped    inside a long text
  under "Your order"  the heading or label above it
  scrolled 588 px in main.stage
                      what was scrolled, and how far
A comment without these lines is an older one: only its
percentages are known, and they do not count what was
scrolled inside a box of the screen.

LOOK at the place before you change anything:
  tcli proto shot <id> --comment 3      one picture
  tcli proto shot <id> --comment all --out <folder>
  tcli proto shot <id> --comment 3 --version latest
It draws the version the comment was made on, scrolled
as it was, with a ring on the place. "place uncertain":
the element is not on the screen as it opens (it needs a
tap or some typing first), or that version has it not.
In --json: "anchor" (the fields) and "where" (the lines).

For each open comment: change the design, push a new
version with a --message that says what you did, then
  tcli proto reply <id> 3 --text "Made the button larger"
  tcli proto resolve <id> 3 --note "Done in v4"
Resolve a comment only when you changed what it asked
for. If it is unclear, reply with a question and leave
it open. The user can reopen a comment.

The user's "Ask the agent to revise" button sends a
message into the session that made the prototype; it
names the prototype and says to read the open comments.
`,
};

const shortDate = value => (typeof value === 'string' && value.length >= 16 ? value.slice(0, 16).replace('T', ' ') : '-');
const percent = value => `${Math.round(Number(value) * 100)}%`;

// The id in an argument: the id itself or a page link (`.../h5?proto=pr-...`).
function protoIdOf(ref, usage) {
  const match = ID.exec(String(ref == null ? '' : ref));
  if (!match) throw usage('Name the prototype by its id (pr-xxxxxxxxxx) or the page link: tcli proto list shows them');
  return match[0];
}
// `3`, `#3` or `c3` -> `c3`.
function commentIdOf(ref, usage) {
  const match = /^[#c]?(\d{1,6})$/i.exec(String(ref == null ? '' : ref).trim());
  if (!match || match[1] === '0') throw usage('Name the comment by its number: 3, #3 or c3 (tcli proto comments shows them)');
  return `c${Number(match[1])}`;
}

// A version number: `3`, `v3`, or `latest`. Returns the number, or 'latest'.
function versionRefOf(ref, usage, { allowLatest = false } = {}) {
  const text = String(ref == null ? '' : ref).trim().toLowerCase();
  if (allowLatest && (text === 'latest' || text === 'current')) return 'latest';
  const match = /^v?([1-9]\d{0,8})$/.exec(text);
  if (!match) throw usage(`Name the version by its number: 3 or v3${allowLatest ? ', or latest' : ''} (tcli proto versions lists them)`);
  return Number(match[1]);
}

const DIFF_LINES = 60; // the diff lines shown for one screen
const DIFF_TOTAL = 5; // the total is this many times the limit of one screen

function createProtoGroup({ parseArgs, callJson, usage, EXIT, CliError }) {
  const done = (ctx, flags, json, text) => { ctx.out(flags.json ? JSON.stringify(json, null, 2) : text); return EXIT.ok; };
  const path_ = id => `/prototypes/${encodeURIComponent(id)}`;
  // The page's own address of a prototype (and screen): `pageLink` of the server; an older server has only `link`, which is the page address too.
  const pageLinkWith = (prototype, screen) => {
    const page = prototype.pageLink || prototype.link;
    return page ? `${page}${screen ? `&screen=${encodeURIComponent(screen)}` : ''}` : '';
  };
  // The link to give the person: app-first (`/open?to=...`: the T-Agent Android app when the phone has it, else the page), or with `web` the plain page address.
  const linkWith = (prototype, screen, { web = false } = {}) => (web ? pageLinkWith(prototype, screen) : appFirstLink(pageLinkWith(prototype, screen)));

  // The one-line description of a comment for the lists.
  const commentLine = comment => `#${comment.n} [${comment.status}] ${comment.screen} (${percent(comment.x)}, ${percent(comment.y)}) ${comment.device} v${comment.version} by ${comment.author}: ${String(comment.text).replace(/\s+/g, ' ')}`;
  const whereOf = comment => describeAnchor(comment.anchor, doc.DEVICES[comment.device]);
  const commentLines = comment => [commentLine(comment), ...whereOf(comment).map(line => `    ${line}`), ...(comment.replies || []).map(reply => `    ${reply.author} ${shortDate(reply.at)}: ${String(reply.text).replace(/\s+/g, ' ')}`)];

  async function list(ctx, argv) {
    const { flags, positional } = parseArgs(argv, {});
    if (positional.length) throw usage('Usage: tcli proto list [--json]');
    const answer = await callJson(ctx.relay(), 'GET', '/prototypes');
    const rows = Array.isArray(answer && answer.prototypes) ? answer.prototypes : [];
    if (flags.json) { ctx.out(JSON.stringify(answer, null, 2)); return EXIT.ok; }
    if (!rows.length) { ctx.out('No prototypes (tcli proto new --title T)'); return EXIT.ok; }
    ctx.out(rows.map(row => `${row.id}  v${row.version}  ${String(row.screens).padStart(2)} screens  ${String(row.comments.open).padStart(2)} open  ${row.device.padEnd(7)}  ${shortDate(row.updatedAt)}  ${row.title}`).join('\n'));
    return EXIT.ok;
  }

  async function show(ctx, argv) {
    const { flags, positional } = parseArgs(argv, {});
    if (positional.length !== 1) throw usage('Usage: tcli proto show <prototype> [--json]');
    const id = protoIdOf(positional[0], usage);
    const prototype = await callJson(ctx.relay(), 'GET', path_(id));
    if (flags.json) { ctx.out(JSON.stringify(prototype, null, 2)); return EXIT.ok; }
    const open = prototype.comments.filter(comment => comment.status === 'open').length;
    const lines = [
      `${prototype.title}  (${prototype.id}, ${prototype.device}, version ${prototype.version}, edited ${shortDate(prototype.updatedAt)})`,
      ...(prototype.description ? [prototype.description] : []),
      `Comments: ${open} open, ${prototype.comments.length - open} resolved`,
      ...(prototype.link ? [`Link: ${prototype.link}`] : []),
      'Screens:',
      ...(prototype.screens.length ? prototype.screens.map(screen => {
        const targets = doc.goTargets(screen.html);
        return `  ${screen.id}${screen.id === prototype.start ? ' (start)' : ''}  ${screen.name}${targets.length ? `  -> ${targets.join(', ')}` : ''}`;
      }) : ['  none yet: tcli proto push']),
      ...(prototype.versions.length ? ['Versions:', ...prototype.versions.slice(-5).map(entry => `  v${entry.n}  ${shortDate(entry.at)}  ${entry.message || '-'}`)] : []),
    ];
    ctx.out(lines.join('\n'));
    return EXIT.ok;
  }

  async function create(ctx, argv) {
    const { flags, positional } = parseArgs(argv, { values: ['title', 'device', 'description'] });
    if (positional.length) throw usage('Usage: tcli proto new --title T [--device phone|tablet|desktop] [--description D] [--json]');
    if (typeof flags.title !== 'string' || !flags.title.trim()) throw usage('new needs --title');
    if (flags.device !== undefined && !doc.DEVICE_NAMES.includes(flags.device)) throw usage(`--device is one of ${doc.DEVICE_NAMES.join(', ')}`);
    const prototype = await callJson(ctx.relay(), 'POST', '/prototypes', { body: { title: flags.title, ...(flags.device ? { device: flags.device } : {}), ...(flags.description !== undefined ? { description: flags.description } : {}) } });
    return done(ctx, flags, prototype, `Created ${prototype.id}  ${prototype.title}  (${prototype.device})\nLink: ${prototype.link}\nNext: write the screens in a folder and run: tcli proto push ${prototype.id} --dir <folder>   (tcli proto help author)`);
  }

  function readFolder(dir) {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (error) {
      throw usage(error && error.code === 'ENOENT' ? `The folder ${dir} does not exist` : `Cannot read the folder ${dir}: ${error && error.code}`);
    }
    const files = {};
    for (const entry of entries) {
      if (!entry.isFile() || !FOLDER_FILES.test(entry.name)) continue;
      const text = fs.readFileSync(path.join(dir, entry.name), 'utf8');
      files[entry.name] = text;
    }
    return files;
  }

  async function push(ctx, argv) {
    const { flags, positional } = parseArgs(argv, { values: ['dir', 'message', 'start'] });
    if (positional.length !== 1 || typeof flags.dir !== 'string') throw usage('Usage: tcli proto push <prototype> --dir <folder> [--message M] [--start <screen>] [--json]');
    const id = protoIdOf(positional[0], usage);
    let body;
    try { body = doc.screensFromFiles(readFolder(path.resolve(ctx.cwd || process.cwd(), flags.dir)), { start: flags.start || '' }); } catch (error) {
      if (error instanceof doc.FolderError) throw usage(error.message);
      throw error;
    }
    if (flags.message !== undefined) body.message = flags.message;
    const saved = await callJson(ctx.relay(), 'PUT', path_(id), { body, timeoutMs: 120000 });
    return done(ctx, flags, saved, `Pushed ${saved.id}: version ${saved.version}, ${saved.screens.length} screens, start "${saved.start}"\nLink: ${saved.link}\nCheck every screen: tcli proto shot ${saved.id} --screen <screen>`);
  }

  async function pull(ctx, argv) {
    const { flags, positional } = parseArgs(argv, { values: ['dir', 'version'] });
    if (positional.length !== 1 || typeof flags.dir !== 'string') throw usage('Usage: tcli proto pull <prototype> --dir <folder> [--version N] [--json]');
    if (flags.version !== undefined && !/^[1-9]\d{0,8}$/.test(flags.version)) throw usage('--version is a version number');
    const id = protoIdOf(positional[0], usage);
    const relay = ctx.relay();
    const prototype = flags.version === undefined ? await callJson(relay, 'GET', path_(id)) : await callJson(relay, 'GET', `${path_(id)}/versions/${flags.version}`);
    const files = doc.filesFromPrototype(prototype);
    const dir = path.resolve(ctx.cwd || process.cwd(), flags.dir);
    fs.mkdirSync(dir, { recursive: true });
    const stale = fs.readdirSync(dir).filter(name => /\.html?$/i.test(name) && !Object.prototype.hasOwnProperty.call(files, name));
    if (stale.length) throw usage(`The folder has screens that are not in this prototype: ${stale.join(', ')}. A push would add them back; use an empty folder`);
    for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), text);
    const names = Object.keys(files);
    return done(ctx, flags, { id, version: flags.version ? Number(flags.version) : prototype.version, dir, files: names }, `Wrote ${names.length} files to ${dir}: ${names.join(', ')}\nEdit them, then: tcli proto push ${id} --dir ${flags.dir}`);
  }

  async function versions(ctx, argv) {
    const { flags, positional } = parseArgs(argv, {});
    if (positional.length !== 1) throw usage('Usage: tcli proto versions <prototype> [--json]');
    const id = protoIdOf(positional[0], usage);
    const relay = ctx.relay();
    const answer = await callJson(relay, 'GET', `${path_(id)}/versions`);
    const rows = Array.isArray(answer && answer.versions) ? answer.versions.slice().sort((a, b) => b.n - a.n) : [];
    if (flags.json) { ctx.out(JSON.stringify({ id, versions: rows }, null, 2)); return EXIT.ok; }
    if (!rows.length) { ctx.out(`No versions of ${id} yet (tcli proto push)`); return EXIT.ok; }
    ctx.out([`${id}: ${rows.length} kept version${rows.length === 1 ? '' : 's'}, newest first`, ...rows.map((row, index) => {
      const screens = Number.isSafeInteger(row.screens) ? `${String(row.screens).padStart(2)} screens` : '   ? screens';
      return `  v${row.n}${index === 0 ? ' (latest)' : ''}  ${shortDate(row.at)}  ${row.by ? 'agent' : 'person'}  ${screens}  ${row.message || '-'}`;
    })].join('\n'));
    return EXIT.ok;
  }

  async function snapshotOf(relay, id, ref, latest) {
    return callJson(relay, 'GET', `${path_(id)}/versions/${ref === 'latest' ? latest : ref}`);
  }

  async function diff(ctx, argv) {
    const { flags, positional } = parseArgs(argv, { values: ['lines'] });
    if (positional.length !== 3) throw usage('Usage: tcli proto diff <prototype> <a> <b> [--lines N] [--json]   (a and b: version numbers, or latest)');
    if (flags.lines !== undefined && !/^[1-9]\d{0,3}$/.test(flags.lines)) throw usage('--lines is a number of diff lines per screen (1 to 9999)');
    const id = protoIdOf(positional[0], usage);
    const refA = versionRefOf(positional[1], usage, { allowLatest: true });
    const refB = versionRefOf(positional[2], usage, { allowLatest: true });
    const perScreen = flags.lines ? Number(flags.lines) : DIFF_LINES;
    const relay = ctx.relay();
    const latest = refA === 'latest' || refB === 'latest' ? (await callJson(relay, 'GET', `${path_(id)}/head`)).version : 0;
    const numberA = refA === 'latest' ? latest : refA;
    const numberB = refB === 'latest' ? latest : refB;
    const [snapA, snapB] = [await snapshotOf(relay, id, numberA, latest), await snapshotOf(relay, id, numberB, latest)];
    const result = compare.compareSnapshots(snapA, snapB);
    const byIdA = new Map(snapA.screens.map(screen => [screen.id, screen]));
    const byIdB = new Map(snapB.screens.map(screen => [screen.id, screen]));
    let budget = perScreen * DIFF_TOTAL;
    const diffs = [];
    for (const entry of result.screens.filter(screen => screen.status === 'changed' && screen.reasons.includes('html'))) {
      const limit = Math.max(0, Math.min(perScreen, budget));
      const made = limit ? compare.unifiedDiff(byIdA.get(entry.id).html, byIdB.get(entry.id).html, { maxLines: limit, labelA: `${entry.id}.html (version ${numberA})`, labelB: `${entry.id}.html (version ${numberB})` }) : { text: '', added: 0, removed: 0, truncated: true, omitted: true };
      budget -= made.text ? made.text.split('\n').length : 0;
      diffs.push({ id: entry.id, ...made });
    }
    const cssDiff = result.cssChanged ? compare.unifiedDiff(snapA.css, snapB.css, { maxLines: Math.min(perScreen, 40), labelA: `style.css (version ${numberA})`, labelB: `style.css (version ${numberB})` }) : null;
    if (flags.json) {
      ctx.out(JSON.stringify({ id, a: numberA, b: numberB, ...result, diffs, css: cssDiff }, null, 2));
      return EXIT.ok;
    }
    const mark = { added: '+ added  ', removed: '- removed', changed: '~ changed', unchanged: '= same   ' };
    const { counts } = result;
    const lines = [
      `${id}: version ${numberA} -> version ${numberB}`,
      result.changed ? `Screens: ${counts.added} added, ${counts.removed} removed, ${counts.changed} changed, ${counts.unchanged} unchanged${result.cssChanged ? '; style.css changed' : ''}` : 'No difference: the two versions are the same',
      ...(result.start ? [`Start screen: ${result.start.from || '-'} -> ${result.start.to || '-'}`] : []),
      ...(result.device ? [`Device: ${result.device.from || '-'} -> ${result.device.to || '-'}`] : []),
      ...result.screens.filter(screen => screen.status !== 'unchanged').map(screen => `  ${mark[screen.status]}  ${screen.id}  ${screen.name}${screen.reasons.length ? `  (${screen.reasons.map(reason => ({ html: 'html', name: 'name', css: 'style.css' }[reason])).join(', ')})` : ''}`),
    ];
    const same = result.screens.filter(screen => screen.status === 'unchanged').map(screen => screen.id);
    if (same.length) lines.push(`  ${mark.unchanged}  ${same.join(', ')}`);
    for (const entry of diffs) lines.push('', entry.omitted ? `(diff of ${entry.id} left out: the output limit; use --lines or tcli proto pull --version)` : entry.text);
    if (cssDiff && cssDiff.text) lines.push('', cssDiff.text);
    ctx.out(lines.join('\n'));
    return EXIT.ok;
  }

  async function restore(ctx, argv) {
    const { flags, positional } = parseArgs(argv, {});
    if (positional.length !== 2) throw usage('Usage: tcli proto restore <prototype> <version> [--json]');
    const id = protoIdOf(positional[0], usage);
    const number = versionRefOf(positional[1], usage);
    const saved = await callJson(ctx.relay(), 'POST', `${path_(id)}/versions/${number}/restore`, { body: {}, timeoutMs: 120000 });
    return done(ctx, flags, saved, `Restored version ${number} of ${saved.id} as version ${saved.version}, ${saved.screens.length} screens\nLink: ${saved.link}`);
  }

  async function openLink(ctx, argv) {
    const { flags, positional } = parseArgs(argv, { values: ['screen'], bools: ['web'] });
    if (positional.length !== 1) throw usage('Usage: tcli proto open <prototype> [--screen S] [--web] [--json]');
    const id = protoIdOf(positional[0], usage);
    const prototype = await callJson(ctx.relay(), 'GET', path_(id));
    if (flags.screen !== undefined && !prototype.screens.some(screen => screen.id === flags.screen)) throw new CliError(`No screen "${flags.screen}" in ${id}: ${prototype.screens.map(screen => screen.id).join(', ') || 'no screens yet'}`, EXIT.notFound, { error: 'SCREEN_NOT_FOUND', message: `No screen "${flags.screen}"` });
    const link = linkWith(prototype, flags.screen, { web: Boolean(flags.web) });
    return done(ctx, flags, { id, link }, link);
  }

  async function comments(ctx, argv) {
    const { flags, positional } = parseArgs(argv, { bools: ['open', 'all'] });
    if (positional.length !== 1 || (flags.open && flags.all)) throw usage('Usage: tcli proto comments <prototype> [--open|--all] [--json]');
    const id = protoIdOf(positional[0], usage);
    const prototype = await callJson(ctx.relay(), 'GET', path_(id));
    const shown = flags.all ? prototype.comments : prototype.comments.filter(comment => comment.status === 'open');
    if (flags.json) { ctx.out(JSON.stringify({ id, title: prototype.title, version: prototype.version, comments: shown.map(comment => (comment.anchor ? { ...comment, where: whereOf(comment) } : comment)) }, null, 2)); return EXIT.ok; }
    if (!shown.length) { ctx.out(flags.all ? `No comments on ${id}` : `No open comments on ${id}`); return EXIT.ok; }
    ctx.out([`${prototype.title} (${id}, version ${prototype.version}): ${shown.length} ${flags.all ? '' : 'open '}comment${shown.length === 1 ? '' : 's'}`, ...shown.flatMap(commentLines)].join('\n'));
    return EXIT.ok;
  }

  async function reply(ctx, argv) {
    const { flags, positional } = parseArgs(argv, { values: ['text'] });
    if (positional.length !== 2 || typeof flags.text !== 'string') throw usage('Usage: tcli proto reply <prototype> <comment> --text T [--json]');
    const id = protoIdOf(positional[0], usage);
    const comment = await callJson(ctx.relay(), 'POST', `${path_(id)}/comments/${commentIdOf(positional[1], usage)}/replies`, { body: { text: flags.text } });
    return done(ctx, flags, comment, `Replied to #${comment.n}`);
  }

  async function resolve(ctx, argv) {
    const { flags, positional } = parseArgs(argv, { values: ['note'] });
    if (positional.length !== 2) throw usage('Usage: tcli proto resolve <prototype> <comment> [--note T] [--json]');
    const id = protoIdOf(positional[0], usage);
    const comment = await callJson(ctx.relay(), 'PATCH', `${path_(id)}/comments/${commentIdOf(positional[1], usage)}`, { body: { status: 'resolved', ...(flags.note !== undefined ? { note: flags.note } : {}) } });
    return done(ctx, flags, comment, `Resolved #${comment.n}`);
  }

  async function remove(ctx, argv) {
    const { flags, positional } = parseArgs(argv, { bools: ['yes'] });
    if (positional.length !== 1) throw usage('Usage: tcli proto rm <prototype> --yes');
    if (!flags.yes) throw usage('rm needs --yes: it deletes the prototype and its comments (ask the user first, add --yes after their yes)');
    const id = protoIdOf(positional[0], usage);
    await callJson(ctx.relay(), 'DELETE', path_(id));
    return done(ctx, flags, { id, removed: true }, `Removed ${id}`);
  }

  // ---- shot: a PNG of a screen, drawn the way the page draws it (the same sandboxed iframe) ----
  // Playwright is a development dependency of T-Agent: it is used only when this install has it and its Chromium is installed; otherwise exit 4 with the way through
  // the user's own browser. Playwright is loaded from the folder above scripts/ (this install), never from the folder the command runs in.
  function loadChromium() {
    let entry;
    try { entry = require.resolve('playwright', { paths: [path.join(__dirname, '..')] }); } catch { return null; }
    try {
      const { chromium } = require(entry);
      const executable = chromium.executablePath();
      return executable && fs.existsSync(executable) ? chromium : null;
    } catch { return null; }
  }
  const noBrowser = (id, link) => new CliError(`shot needs Playwright's Chromium on this engine, and it is not installed. Open the prototype in the browser instead: tcli browser open "${link || `<link from tcli proto open ${id}>`}" and then tcli browser shot (see the browser skill)`, EXIT.server, { error: 'SHOT_UNAVAILABLE', message: 'Playwright Chromium is not installed on this engine' });

  // The page a screen is drawn in for a picture: the same sandboxed iframe as on the Prototypes page.
  async function openScreen(browser, { html, css, size, scale }) {
    const page = await browser.newPage({ viewport: { width: size.width, height: size.height }, deviceScaleFactor: scale });
    const attribute = doc.srcdocOf({ html, css }).replace(/&/g, '&amp;').replace(/"/g, '&quot;');
    await page.setContent(`<!doctype html><html><body style="margin:0;background:#fff"><iframe id="f" sandbox="allow-scripts" style="border:0;display:block;width:${size.width}px;height:${size.height}px" srcdoc="${attribute}"></iframe></body></html>`, { waitUntil: 'load' });
    await page.waitForTimeout(250); // the screen's own scripts and fonts settle
    return page;
  }
  async function savePicture(page, size, out) {
    const png = await page.screenshot({ type: 'png', clip: { x: 0, y: 0, width: size.width, height: size.height } });
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, png);
  }
  async function withBrowser(chromium, run) {
    let browser;
    try {
      browser = await chromium.launch({ headless: true });
      return await run(browser);
    } catch (error) {
      throw new CliError(`shot failed: ${String(error && error.message ? error.message : error).split('\n')[0]}`, EXIT.server, { error: 'SHOT_FAILED', message: 'The screenshot failed' });
    } finally {
      if (browser) await browser.close().catch(() => {});
    }
  }

  const SHOT_USAGE = 'Usage: tcli proto shot <prototype> [--screen S | --comment 3|3,5|all] [--version N|latest] [--device phone|tablet|desktop] [--out file.png] [--scale 1|2] [--json]';
  async function shot(ctx, argv) {
    const { flags, positional } = parseArgs(argv, { values: ['screen', 'device', 'out', 'scale', 'comment', 'version'] });
    if (positional.length !== 1 || (flags.comment !== undefined && flags.screen !== undefined)) throw usage(SHOT_USAGE);
    if (flags.device !== undefined && !doc.DEVICE_NAMES.includes(flags.device)) throw usage(`--device is one of ${doc.DEVICE_NAMES.join(', ')}`);
    if (flags.scale !== undefined && !['1', '2'].includes(flags.scale)) throw usage('--scale is 1 or 2');
    const version = flags.version === undefined ? '' : versionRefOf(flags.version, usage, { allowLatest: true });
    const id = protoIdOf(positional[0], usage);
    const relay = ctx.relay();
    const prototype = await callJson(relay, 'GET', path_(id));
    if (!prototype.screens.length) throw new CliError(`${id} has no screens yet: tcli proto push`, EXIT.notFound, { error: 'SCREEN_NOT_FOUND', message: 'No screens yet' });
    const chromiumOf = screenId => {
      const chromium = typeof ctx.chromium === 'function' ? ctx.chromium() : loadChromium(); // ctx.chromium: the tests' hook
      if (!chromium) throw noBrowser(id, pageLinkWith(prototype, screenId));
      return chromium;
    };
    if (flags.comment !== undefined) return shotComments(ctx, { flags, version, id, relay, prototype, chromiumOf });
    const source = version && version !== 'latest' && version !== prototype.version ? await callJson(relay, 'GET', `${path_(id)}/versions/${version}`) : prototype;
    const wanted = flags.screen || source.start || source.screens[0].id;
    const screen = source.screens.find(entry => entry.id === wanted);
    if (!screen) throw new CliError(`No screen "${wanted}" in ${id}: ${source.screens.map(entry => entry.id).join(', ')}`, EXIT.notFound, { error: 'SCREEN_NOT_FOUND', message: `No screen "${wanted}"` });
    const chromium = chromiumOf(wanted);
    const size = doc.DEVICES[flags.device || source.device];
    const out = flags.out ? path.resolve(ctx.cwd || process.cwd(), flags.out) : path.join(os.tmpdir(), `tagent-proto-${id}-${screen.id}-${Date.now()}.png`);
    await withBrowser(chromium, async browser => savePicture(await openScreen(browser, { html: screen.html, css: source.css, size, scale: Number(flags.scale || 1) }), size, out));
    return done(ctx, flags, { id, screen: screen.id, device: flags.device || source.device, path: out }, out);
  }

  // ---- shot --comment: the screen as it was at the tap, with a ring on the place ("tcli proto" in docs/design/prototypes.md) ----
  // Runs in the picture's page: asks the screen to show the comment (the bridge's tagent-proto-show) and draws the ring. Returns the state of its place.
  function showInPage({ comment, same, restore }) {
    /* global window, document */
    return new Promise(resolve => {
      const frame = document.getElementById('f');
      let place = null;
      let meta = null;
      const finish = () => {
        window.removeEventListener('message', hear);
        clearTimeout(timer);
        const found = place && (place.state === 'on' || place.state === 'out');
        const x = found ? place.x : comment.x * frame.clientWidth;
        const y = found ? place.y : comment.y * (meta ? meta.height : frame.clientHeight) - (meta ? meta.scrollY : 0);
        const state = found ? place.state : comment.anchor ? 'uncertain' : 'fractions';
        const ring = document.createElement('div');
        ring.style.cssText = `position:fixed;left:${x - 16}px;top:${y - 16}px;width:32px;height:32px;box-sizing:border-box;border-radius:50%;border:3px ${state === 'uncertain' ? 'dashed #e65100' : 'solid #1565c0'};box-shadow:0 0 0 2px #fff,inset 0 0 0 1px #fff`;
        const label = document.createElement('div'); // beside the ring, so that what was tapped stays in sight
        label.textContent = `#${comment.n}${state === 'uncertain' ? ' ?' : ''}`;
        label.style.cssText = `position:fixed;${x > frame.clientWidth - 70 ? `right:${frame.clientWidth - x + 18}px` : `left:${x + 18}px`};top:${Math.max(2, y - 30)}px;padding:2px 6px;border-radius:9px;background:${state === 'uncertain' ? '#e65100' : '#1565c0'};color:#fff;font:600 13px/16px system-ui,sans-serif;box-shadow:0 0 0 2px #fff`;
        document.body.append(ring, label);
        resolve(state);
      };
      const hear = event => {
        if (event.source !== frame.contentWindow || !event.data) return;
        if (event.data.type === 'tagent-proto-places' && Array.isArray(event.data.places)) place = event.data.places[0] || null;
        else if (event.data.type === 'tagent-proto-meta') meta = event.data;
        else if (event.data.type === 'tagent-proto-shown') finish();
      };
      const timer = setTimeout(finish, 5000); // a screen that does not answer
      window.addEventListener('message', hear);
      const post = message => frame.contentWindow.postMessage(message, '*');
      if (comment.anchor) post({ type: 'tagent-proto-pins', pins: [{ id: comment.id, anchor: comment.anchor, same }] });
      post({ type: 'tagent-proto-show', id: comment.id, anchor: comment.anchor || null, y: comment.y, same, restore });
    });
  }
  const PLACE_WORDS = { on: 'on its element', out: 'at the edge of the box it is scrolled out of', uncertain: 'place uncertain: its element is not on this screen as it opens', fractions: 'by its percentages only (an older comment)' };

  async function shotComments(ctx, { flags, version, id, relay, prototype, chromiumOf }) {
    const all = flags.comment.trim().toLowerCase() === 'all';
    const ids = all ? [] : [...new Set(flags.comment.split(',').map(ref => commentIdOf(ref, usage)))];
    const missing = ids.find(ref => !prototype.comments.some(comment => comment.id === ref));
    if (missing) throw new CliError(`No comment #${missing.slice(1)} on ${id} (tcli proto comments --all lists them)`, EXIT.notFound, { error: 'COMMENT_NOT_FOUND', message: 'Comment not found' });
    const chosen = prototype.comments.filter(comment => (all ? comment.status === 'open' : ids.includes(comment.id)));
    if (!chosen.length) { ctx.out(flags.json ? JSON.stringify({ id, shots: [] }, null, 2) : `No open comments on ${id}`); return EXIT.ok; }
    const sources = new Map([[prototype.version, prototype]]);
    const sourceOf = async comment => {
      const n = version === 'latest' ? prototype.version : version || comment.version;
      if (!sources.has(n)) {
        try { sources.set(n, await callJson(relay, 'GET', `${path_(id)}/versions/${n}`)); } catch (error) {
          if (version || !(error instanceof CliError) || error.exit !== EXIT.notFound) throw error;
          return { n: prototype.version, source: prototype }; // version n is not kept any more
        }
      }
      return { n, source: sources.get(n) };
    };
    const jobs = [];
    for (const comment of chosen) {
      const { n, source } = await sourceOf(comment);
      const screen = source.screens.find(entry => entry.id === comment.screen);
      jobs.push({ comment, n, source, screen, size: flags.device ? doc.DEVICES[flags.device] : (comment.anchor && comment.anchor.frame) || doc.DEVICES[comment.device] || doc.DEVICES[prototype.device] });
    }
    const drawn = jobs.filter(job => job.screen);
    if (!drawn.length) throw new CliError(`The screen of ${jobs.map(job => `#${job.comment.n} (${job.comment.screen})`).join(', ')} is not in version ${jobs[0].n} of ${id}`, EXIT.notFound, { error: 'SCREEN_NOT_FOUND', message: 'The screen of the comment is not in that version' });
    const chromium = chromiumOf(drawn[0].screen.id);
    const given = flags.out ? path.resolve(ctx.cwd || process.cwd(), flags.out) : '';
    const fileOf = job => (!given ? path.join(os.tmpdir(), `tagent-proto-${id}-comment-${job.comment.n}-${Date.now()}.png`) : jobs.length > 1 || !/\.png$/i.test(given) ? path.join(given, `comment-${job.comment.n}.png`) : given);
    const shots = [];
    await withBrowser(chromium, async browser => {
      for (const job of drawn) {
        const page = await openScreen(browser, { html: job.screen.html, css: job.source.css, size: job.size, scale: Number(flags.scale || 1) });
        const { id: commentId, n, x, y, anchor } = job.comment;
        const place = await page.evaluate(showInPage, { comment: { id: commentId, n, x, y, anchor: anchor || null }, same: job.n === job.comment.version, restore: true });
        const out = fileOf(job);
        await savePicture(page, job.size, out);
        await page.close();
        shots.push({ comment: n, screen: job.screen.id, version: job.n, width: job.size.width, height: job.size.height, place, path: out });
      }
    });
    const lines = shots.map(entry => `${entry.path}  #${entry.comment} ${entry.screen} v${entry.version}: ${PLACE_WORDS[entry.place]}`);
    for (const job of jobs) if (!job.screen) lines.push(`#${job.comment.n}: no picture, the screen "${job.comment.screen}" is not in version ${job.n}`);
    return done(ctx, flags, { id, shots }, lines.join('\n'));
  }

  const COMMANDS = { list, show, new: create, push, pull, shot, open: openLink, versions, diff, restore, comments, reply, resolve, rm: remove };

  async function run(commandName, rest, ctx) {
    if (rest.includes('--help') || rest.includes('-h')) { ctx.stdout.write(HELP); return EXIT.ok; }
    if (!Object.prototype.hasOwnProperty.call(COMMANDS, commandName)) throw usage(`Unknown command "proto ${commandName}"; see tcli proto help`);
    return COMMANDS[commandName](ctx, rest);
  }
  function helpTopic(names, { stdout }) {
    const name = String(names[0]).toLowerCase();
    if (names.length > 1 || !Object.prototype.hasOwnProperty.call(TOPICS, name)) throw usage(`Unknown help topic "${names.join(' ')}"; the topics are ${Object.keys(TOPICS).join(', ')}`);
    stdout.write(TOPICS[name]);
    return EXIT.ok;
  }

  return { help: HELP, run, helpTopic };
}

module.exports = { createProtoGroup, HELP, TOPICS, protoIdOf, commentIdOf, versionRefOf };
