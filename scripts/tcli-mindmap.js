'use strict';
// `tcli mindmap ...`: create, read, update and delete mind maps and their topics from a T-Agent terminal, through the relay /api/tcli/mindmaps
// (routes/tcli-mindmap.js), which is the page's own mind map API behind the terminal credential. Wired into scripts/tcli.js with one GROUPS.mindmap line; it gets
// the shared helpers from there. Node built-ins only: the document rules (scripts/mindmap/doc.mjs) and the text converters (scripts/mindmap/text-formats.mjs, no
// package behind them) are loaded with `import()` from this install's own folder. See "Mind maps (tcli mindmap)" in docs/design/tcli.md.
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { parseTaskArg } = require('../lib/map-task-link');

const TEXT_LIMIT = 8 * 1024 * 1024; // bytes of an input file; the server's limit for a whole map is the same
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{3}[0-9a-f]-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TITLE_CHARS = 200;
const FORMATS = ['md', 'txt', 'opml', 'mm', 'json'];

const HELP = `tcli mindmap: read and edit the user's mind maps
(the maps of the Mind maps page)

Usage: tcli mindmap <command> [options]

A <map> is an id or an exact title (any case).
A <topic> is an id, "root", or a topic text that
is unique in the map (ids: tcli mindmap show).
Several matches: exit 1, with the ids of the
matches; use an id.

Maps
  list [--search T]      one line per map
  show <map>             the topic tree, ids
    --depth N            only N levels below root
  create <title>         a new map (root = title)
    --from <file>|-      fill it from Markdown or
                         outline text, or JSON
    --format md|txt|json default: from the name
  rename <map> <title>
  rm <map> --yes         delete the map
  export <map>           print or save the map
    --format md|txt|opml|mm|json   (default md)
    -o <file>|-          default: stdout
    --force              replace a file

Topics
  topic add <map> <parent> <text...>
    --note N  --link URL   prints the new id
    --task ID|INSTANCE:ID  link a T-Attention task
    --before T | --after T a sibling of the new
                           topic (id or text)
  topic edit <map> <topic>
    --text T  --note N  --link URL
    --task ID|INSTANCE:ID
                         empty note, link or task
                         removes it; new root
                         text renames a map
                         whose title was the
                         old root text
  topic mv <map> <topic> <new parent>
    --before T | --after T
  topic bind <map> <topic> <session>
                         bind an agent session
                         (tcli session list)
  topic unbind <map> <topic>
  topic send <map> <topic> --yes
                         send the topic to the
                         nearest bound session
    --with-subtopics     with what is under it
    --text T             send this text instead
  topic rm <map> <topic> --yes
                         the topic and its branch

Options
  --json                 print the JSON answer

An open page shows a change within 10 seconds.
A save that meets a newer revision is read and
applied again once; a second clash is an error.
Ask the user before rm and topic rm: they
delete for good and need --yes. Ask before
topic send too: it writes into a session;
without --yes it only shows what it would send.

Exit codes: 0 ok, 1 usage or refused (several
matches too), 2 not in a T-Agent terminal, 3 not
found, 4 server, network or main engine offline.
`;

// ---------- The tree: pure helpers on a document (the editor's { nodeData, arrows, summaries, direction }) ----------

const oneLine = value => String(value == null ? '' : value).replace(/\s*[\r\n]+\s*/g, ' ').trim();

// Every topic with where it is: [{ node, parent, index, depth, trail }] in reading order (the root first).
function entriesOf(doc) {
  const out = [];
  const walk = (node, parent, index, depth, trail) => {
    const here = [...trail, oneLine(node.topic)];
    out.push({ node, parent, index, depth, trail: here });
    (node.children || []).forEach((child, i) => walk(child, node, i, depth + 1, here));
  };
  walk(doc.nodeData, null, 0, 0, []);
  return out;
}

const countTopics = node => 1 + (node.children || []).reduce((sum, child) => sum + countTopics(child), 0);

function candidateLines(matches) {
  return matches.slice(0, 10).map(entry => `  [${entry.node.id}] ${entry.trail.join(' > ')}`).concat(matches.length > 10 ? [`  ... and ${matches.length - 10} more`] : []).join('\n');
}

// The topic `ref` names, among `entries`: an id, then "root" (only where `allowRoot`), then a topic text that is unique. Not found is exit 3, several is exit 1.
function findTopic(entries, ref, { usage, notFound, allowRoot = true, label = 'topic' }) {
  const text = String(ref == null ? '' : ref).trim();
  if (!text) throw usage(`The ${label} is empty`);
  const byId = entries.find(entry => entry.node.id === text);
  if (byId) return byId;
  if (allowRoot && text === 'root') return entries[0];
  const matches = entries.filter(entry => oneLine(entry.node.topic) === text);
  if (matches.length === 1) return matches[0];
  if (matches.length > 1) throw usage(`"${text}" is the text of ${matches.length} topics; use an id:\n${candidateLines(matches)}`);
  throw notFound(`No ${label} "${text}" in this map`);
}

// A topic added, removed or moved among the children of `parent` shifts the ranges of the summaries drawn over those children (`start`..`end`, child indexes).
function shiftSummaries(doc, parentId, index, delta) {
  doc.summaries = (doc.summaries || []).flatMap(summary => {
    if (summary.parent !== parentId) return [summary];
    let { start, end } = summary;
    if (delta > 0) { if (start >= index) start += 1; if (end >= index) end += 1; } else {
      if (index < start) start -= 1;
      if (index <= end) end -= 1;
      if (end < start) return [];
    }
    return [{ ...summary, start, end }];
  });
}

function insertChild(doc, parent, index, node) {
  parent.children = parent.children || [];
  const at = Math.max(0, Math.min(index, parent.children.length));
  parent.children.splice(at, 0, node);
  shiftSummaries(doc, parent.id, at, 1);
}

function removeChild(doc, parent, index) {
  const [node] = parent.children.splice(index, 1);
  shiftSummaries(doc, parent.id, index, -1);
  return node;
}

// The lines of `tcli mindmap show`: one topic per line, "- <text>  [<id>]", the root marked, a link after the id, a note as "> " lines under its topic.
function renderTree(doc, { depth = Infinity } = {}) {
  const lines = [];
  const walk = (node, level, isRoot) => {
    const pad = '  '.repeat(level);
    const link = typeof node.hyperLink === 'string' && node.hyperLink ? ` ${node.hyperLink}` : '';
    const hidden = level >= depth && (node.children || []).length ? ` (+${(node.children || []).reduce((sum, child) => sum + countTopics(child), 0)} below)` : '';
    const task = node.task && node.task.id ? ` task:${node.task.id}` : '';
    const bound = node.session ? ` session:${node.session.instance}/${node.session.task}:${node.session.terminal}` : '';
    const sent = node.sent ? ` sent:${node.sent.at.slice(0, 16)}Z` : '';
    lines.push(`${pad}- ${oneLine(node.topic)}  [${node.id}]${isRoot ? ' (root)' : ''}${link}${task}${bound}${sent}${hidden}`);
    if (node.note) for (const line of String(node.note).split(/\r\n|\r|\n/)) lines.push(line.trim() ? `${pad}  > ${line.trim()}` : `${pad}  >`);
    if (level < depth) (node.children || []).forEach(child => walk(child, level + 1, false));
  };
  walk(doc.nodeData, 0, true);
  return lines;
}

const shortDate = value => (typeof value === 'string' && value.length >= 16 ? value.slice(0, 16).replace('T', ' ') : '-');

// The sentences the page shows when the maps are out of reach (docs/design/mind-maps.md, "With a main engine, when it is away" and "A company computer whose home is away").
function offlineBanner(answer) {
  const sync = answer && typeof answer === 'object' ? answer.sync : null;
  if (sync && sync.main && sync.main.online === false) return `${sync.main.name || 'The main engine'}, the main engine, is offline. Mind maps open again when it is back.`;
  return '';
}
function cacheBanner(answer) {
  const sync = answer && typeof answer === 'object' ? answer.sync : null;
  if (!sync || !sync.cache_only || sync.home_online !== false) return '';
  const home = sync.home_name || 'The home computer';
  return `${home} can't be reached. These are the maps opened on this computer lately; changes are kept here and move to ${home} when it is back.${sync.waiting ? ` ${sync.waiting} changes wait.` : ''}`;
}

// ---------- The group ----------

function createMindmapGroup({ parseArgs, callJson, usage, EXIT, CliError, humanSize }) {
  const notFound = message => new CliError(message, EXIT.notFound, { error: 'MINDMAP_NOT_FOUND', message });
  let loaded = null;
  // doc.mjs and text-formats.mjs of this install (ES modules, no package behind them), loaded when a command first needs them.
  const modules = () => {
    if (!loaded) {
      const dir = path.join(__dirname, 'mindmap');
      loaded = Promise.all(['doc.mjs', 'text-formats.mjs', 'session-send.mjs'].map(name => import(pathToFileURL(path.join(dir, name)).href)))
        .then(([doc, formats, send]) => ({ doc, formats, send }), error => { throw new CliError(`Cannot load the mind map converters from ${dir}: ${error.message}`, EXIT.server); });
    }
    return loaded;
  };

  const find = (entries, ref, options) => findTopic(entries, ref, { usage, notFound, ...options });

  const cleanTitle = value => {
    const title = typeof value === 'string' ? value.trim() : '';
    if (!title || [...title].length > TITLE_CHARS || /[\r\n\v\f\u0085\u2028\u2029]/.test(title)) throw usage(`The title must be 1 to ${TITLE_CHARS} characters on one line`);
    return title;
  };

  async function readStdin(stdin) {
    const chunks = [];
    let size = 0;
    for await (const chunk of stdin) {
      size += chunk.length;
      if (size > TEXT_LIMIT) throw usage('The input is larger than 8 MB');
      chunks.push(Buffer.from(chunk));
    }
    return Buffer.concat(chunks);
  }

  // The maps (the server's list answer), or an error with the page's sentence when the main engine that keeps them is away.
  async function listMaps(relay) {
    const answer = await callJson(relay, 'GET', '/mindmaps');
    const banner = offlineBanner(answer);
    if (banner) throw new CliError(banner, EXIT.server, { error: 'MINDMAP_HOME_OFFLINE', message: banner });
    return { answer, maps: Array.isArray(answer && answer.maps) ? answer.maps : [] };
  }

  // <map>: an id, or a title (any case) that exactly one map has. Returns { id, title? }.
  async function resolveMap(relay, ref) {
    const text = String(ref == null ? '' : ref).trim();
    if (!text) throw usage('The map is empty (an id or an exact title)');
    if (UUID.test(text)) return { id: text.toLowerCase() };
    const { maps } = await listMaps(relay);
    const wanted = text.toLowerCase();
    const matches = maps.filter(map => String(map.title || '').trim().toLowerCase() === wanted);
    if (matches.length === 1) return { id: matches[0].id, title: matches[0].title };
    if (!matches.length) throw notFound(`No mind map titled "${text}" (tcli mindmap list)`);
    throw usage(`${matches.length} mind maps are titled "${text}"; use an id:\n${matches.map(map => `  ${map.id}  ${shortDate(map.updated_at)}  ${map.title}`).join('\n')}`);
  }

  const readMap = (relay, id) => callJson(relay, 'GET', `/mindmaps/${encodeURIComponent(id)}`);

  // The document of a record in the page's form; a map the page never saved (data: null) has just its root, the title.
  function docOf(mods, record) {
    try {
      return mods.doc.sanitizeDoc(record.data && typeof record.data === 'object' ? record.data : mods.doc.blankDoc(record.title));
    } catch (error) {
      if (error instanceof mods.doc.DocError) throw new CliError(`This map cannot be read: ${error.message}`, EXIT.server);
      throw error;
    }
  }

  // What is stored: the page's form (plainDoc), checked against the limits of doc.mjs again (topics, depth), with nothing silently clipped.
  function storable(mods, doc) {
    const check = node => {
      if (typeof node.topic === 'string' && node.topic.length > mods.doc.LIMITS.text) throw usage(`A topic text is longer than ${mods.doc.LIMITS.text} characters`);
      if (typeof node.note === 'string' && node.note.length > mods.doc.LIMITS.note) throw usage(`A note is longer than ${mods.doc.LIMITS.note} characters`);
      (node.children || []).forEach(check);
    };
    check(doc.nodeData);
    let clean;
    try { clean = mods.doc.plainDoc(mods.doc.sanitizeDoc(doc)); } catch (error) {
      if (error instanceof mods.doc.DocError) throw usage(error.message);
      throw error;
    }
    if (Buffer.byteLength(JSON.stringify(clean), 'utf8') > TEXT_LIMIT) throw usage('The mind map would be too large (limit: 8 MB)');
    return clean;
  }

  // Read the map, let `change(doc, record)` edit its document, save with the revision that was read. A save that meets a newer revision (409 MINDMAP_CONFLICT) reads
  // the map again and applies the same change to the fresh document, once; a second clash is an error. `change` returns what the command prints.
  async function edit(relay, id, change) {
    const mods = await modules();
    for (let attempt = 0; ; attempt += 1) {
      const record = await readMap(relay, id);
      const doc = docOf(mods, record);
      const result = change(doc, record, mods);
      const data = storable(mods, doc);
      try {
        const saved = await callJson(relay, 'PUT', `/mindmaps/${encodeURIComponent(id)}`, { body: { revision: record.revision, data, features: ['task', 'session', 'done'] } });
        return { result, saved, record };
      } catch (error) {
        const clash = error instanceof CliError && error.body && error.body.error === 'MINDMAP_CONFLICT';
        if (!clash) throw error;
        if (attempt >= 1) throw new CliError('The mind map changed twice while it was being edited, so nothing was saved; read it again (tcli mindmap show) and repeat the command (MINDMAP_CONFLICT)', EXIT.usage, error.body);
      }
    }
  }

  const done = (ctx, flags, json, text) => { ctx.out(flags.json ? JSON.stringify(json, null, 2) : text); return EXIT.ok; };

  // ---- Maps ----

  async function list(ctx, argv) {
    const { flags, positional } = parseArgs(argv, { values: ['search'] });
    if (positional.length) throw usage('Usage: tcli mindmap list [--search T] [--json]');
    const relay = ctx.relay();
    const { answer, maps } = await listMaps(relay);
    const wanted = flags.search === undefined ? null : String(flags.search).toLowerCase();
    const shown = wanted === null ? maps : maps.filter(map => String(map.title || '').toLowerCase().includes(wanted));
    const note = cacheBanner(answer);
    if (note && !flags.json) ctx.stderr.write(`${note}\n`);
    if (flags.json) { ctx.out(JSON.stringify({ ...answer, maps: shown }, null, 2)); return EXIT.ok; }
    if (!shown.length) { ctx.out(wanted === null ? 'No mind maps' : `No mind map has "${flags.search}" in its title`); return EXIT.ok; }
    const size = value => (Number.isFinite(value) ? humanSize(value) : '-');
    ctx.out(shown.map(map => `${map.id}  ${shortDate(map.updated_at)}  ${size(map.size).padStart(7)}  ${map.title}`).join('\n'));
    return EXIT.ok;
  }

  async function show(ctx, argv) {
    const { flags, positional } = parseArgs(argv, { values: ['depth'] });
    if (positional.length !== 1) throw usage('Usage: tcli mindmap show <map> [--depth N] [--json]');
    if (flags.depth !== undefined && !/^\d+$/.test(flags.depth)) throw usage('--depth must be a whole number');
    const relay = ctx.relay();
    const { id } = await resolveMap(relay, positional[0]);
    const record = await readMap(relay, id);
    if (flags.json) { ctx.out(JSON.stringify(record, null, 2)); return EXIT.ok; }
    const mods = await modules();
    const doc = docOf(mods, record);
    ctx.out(`${record.title}  (map ${record.id}, revision ${record.revision}, ${countTopics(doc.nodeData)} topics)`);
    ctx.out(renderTree(doc, { depth: flags.depth === undefined ? Infinity : Number(flags.depth) }).join('\n'));
    return EXIT.ok;
  }

  const FROM_FORMATS = ['md', 'txt', 'json'];
  function formatOfFile(name, given) {
    if (given !== undefined) {
      if (!FROM_FORMATS.includes(given)) throw usage(`--format must be md, txt or json for create (not ${given})`);
      return given;
    }
    if (name === '-') return 'md';
    const ext = path.extname(name).slice(1).toLowerCase();
    if (ext === 'md' || ext === 'markdown') return 'md';
    if (ext === 'txt' || ext === 'text') return 'txt';
    if (ext === 'json') return 'json';
    throw usage(`Cannot tell the format of ${name}; add --format md|txt|json`);
  }

  async function create(ctx, argv) {
    const { flags, positional } = parseArgs(argv, { values: ['from', 'format'] });
    if (positional.length !== 1) throw usage('Usage: tcli mindmap create <title> [--from <file>|-] [--format md|txt|json] [--json]');
    if (flags.format !== undefined && flags.from === undefined) throw usage('--format goes with --from');
    const title = cleanTitle(positional[0]);
    let format = null;
    let bytes = null;
    if (flags.from !== undefined) {
      format = formatOfFile(flags.from, flags.format);
      if (flags.from === '-') bytes = await readStdin(ctx.stdin);
      else {
        const file = path.resolve(ctx.cwd, flags.from);
        let stat;
        try { stat = fs.statSync(file); } catch { throw usage(`${file} does not exist`); }
        if (!stat.isFile()) throw usage(`${file} is not a file`);
        if (stat.size > TEXT_LIMIT) throw usage(`${file} is larger than 8 MB`);
        bytes = fs.readFileSync(file);
      }
    }
    const mods = await modules();
    const { doc: docs, formats } = mods;
    let data;
    try {
      if (bytes === null) data = docs.plainDoc(docs.blankDoc(title));
      else {
        const text = new TextDecoder('utf-8').decode(bytes).replace(/^﻿/, '');
        if (format === 'json') {
          let raw;
          try { raw = JSON.parse(text); } catch { throw usage('The JSON file is not valid JSON'); }
          const source = raw && typeof raw === 'object' && raw.data && typeof raw.data === 'object' && raw.data.nodeData ? raw.data : raw;
          const read = docs.sanitizeDoc(source);
          data = docs.plainDoc({ ...read, nodeData: docs.withoutTaskLinks(read.nodeData) }); // an imported topic is a copy: no task link
        } else data = docs.plainDoc(formats.docFromNodes(formats.parseOutline(text).nodes, title));
      }
    } catch (error) {
      if (error instanceof formats.FormatError || error instanceof docs.DocError) throw usage(error.message);
      throw error;
    }
    if (Buffer.byteLength(JSON.stringify(data), 'utf8') > TEXT_LIMIT) throw usage('The mind map would be too large (limit: 8 MB)');
    const record = await callJson(ctx.relay(), 'POST', '/mindmaps', { body: { title, data } });
    if (flags.json) { ctx.out(JSON.stringify(record, null, 2)); return EXIT.ok; }
    ctx.out(record.id);
    return EXIT.ok;
  }

  async function rename(ctx, argv) {
    const { flags, positional } = parseArgs(argv);
    if (positional.length < 2) throw usage('Usage: tcli mindmap rename <map> <title> [--json]');
    const title = cleanTitle(positional.slice(1).join(' '));
    const relay = ctx.relay();
    const { id } = await resolveMap(relay, positional[0]);
    // The title alone: the revision is the one just read, so a save of the page in between is a 409 (read again once).
    for (let attempt = 0; ; attempt += 1) {
      const record = await readMap(relay, id);
      try {
        const saved = await callJson(relay, 'PUT', `/mindmaps/${encodeURIComponent(id)}`, { body: { revision: record.revision, title } });
        return done(ctx, flags, saved, `Renamed to "${saved.title}"`);
      } catch (error) {
        const clash = error instanceof CliError && error.body && error.body.error === 'MINDMAP_CONFLICT';
        if (!clash) throw error;
        if (attempt >= 1) throw new CliError('The mind map changed twice while it was being renamed, so nothing was saved; repeat the command (MINDMAP_CONFLICT)', EXIT.usage, error.body);
      }
    }
  }

  async function remove(ctx, argv) {
    const { flags, positional } = parseArgs(argv, { bools: ['yes'] });
    if (positional.length !== 1) throw usage('Usage: tcli mindmap rm <map> --yes');
    if (!flags.yes) throw usage('rm needs --yes: it deletes the map from the Mind maps page (add --yes after the user said yes)');
    const relay = ctx.relay();
    const { id, title } = await resolveMap(relay, positional[0]);
    await callJson(relay, 'DELETE', `/mindmaps/${encodeURIComponent(id)}`);
    return done(ctx, flags, { id, removed: true }, `Removed ${title ? `"${title}" ` : ''}(${id})`);
  }

  async function exportMap(ctx, argv) {
    const { flags, positional } = parseArgs(argv, { values: ['format', 'output'], bools: ['force'] });
    if (positional.length !== 1) throw usage('Usage: tcli mindmap export <map> [--format md|txt|opml|mm|json] [-o <file>|-] [--force]');
    const format = flags.format === undefined ? 'md' : flags.format;
    if (!FORMATS.includes(format)) throw usage(`--format must be one of ${FORMATS.join(', ')}`);
    let file = null;
    if (flags.output !== undefined && flags.output !== '-') {
      file = path.resolve(ctx.cwd, flags.output);
      if (fs.existsSync(file) && !flags.force) throw usage(`${file} exists; add --force to replace it`);
    }
    const relay = ctx.relay();
    const { id } = await resolveMap(relay, positional[0]);
    const record = await readMap(relay, id);
    const mods = await modules();
    const { formats } = mods;
    const doc = docOf(mods, record);
    let text;
    if (format === 'md') text = formats.toMarkdown([doc.nodeData]);
    else if (format === 'txt') text = formats.toOutlineText([doc.nodeData]);
    else if (format === 'opml') text = formats.toOpml({ title: record.title, data: doc });
    else if (format === 'mm') text = formats.toFreeMind({ data: doc });
    else text = JSON.stringify({ title: record.title, data: mods.doc.plainDoc(doc) }, null, 2);
    if (!text.endsWith('\n')) text += '\n';
    if (!file) { ctx.stdout.write(text); return EXIT.ok; }
    const part = `${file}.tcli-part-${process.pid}`;
    try {
      fs.writeFileSync(part, text, { mode: 0o644 });
      fs.renameSync(part, file);
    } catch (error) {
      fs.rmSync(part, { force: true });
      throw usage(`Cannot save ${file}: ${error.message}`);
    }
    if (flags.json) ctx.out(JSON.stringify({ id, format, file, bytes: Buffer.byteLength(text) }, null, 2));
    else ctx.out(`Saved ${file} (${humanSize(Buffer.byteLength(text))})`);
    return EXIT.ok;
  }

  // ---- Topics ----

  // The place among the children of `parent` that --before / --after name (an id or a text among those children), else the end.
  function placeAmong(parentEntry, flags, label) {
    if (flags.before !== undefined && flags.after !== undefined) throw usage('Give --before or --after, not both');
    const ref = flags.before !== undefined ? flags.before : flags.after;
    if (ref === undefined) return (parentEntry.node.children || []).length;
    const siblings = (parentEntry.node.children || []).map((node, index) => ({ node, parent: parentEntry.node, index, trail: [...parentEntry.trail, oneLine(node.topic)] }));
    const sibling = find(siblings, ref, { allowRoot: false, label: `topic under "${oneLine(parentEntry.node.topic)}" for ${label}` });
    return flags.before !== undefined ? sibling.index : sibling.index + 1;
  }

  const SAFE_LINK = /^(https?:\/\/|mailto:)/i;
  const cleanLink = value => {
    const text = String(value).trim();
    if (!SAFE_LINK.test(text) || text.length > 2048) throw usage('--link must be an http://, https:// or mailto: address of at most 2048 characters');
    return text;
  };

  // `--task`: the server names the task's engine (a bare id is one of this machine's tasks, the main engine's when there is one).
  async function namedTask(relay, value) {
    if (!parseTaskArg(value)) throw usage('--task must be <id> or <instance>:<id>');
    return callJson(relay, 'GET', '/mindmap-task', { query: { ref: String(value).trim() } });
  }
  // The way back on the task, best effort: the topic is written already, so a failure is a warning and the command still succeeds.
  async function linkBack(ctx, relay, op, task, map, topic, title) {
    try {
      const found = await callJson(relay, 'GET', '/mindmap-task', { query: { ref: `${task.instance}:${task.id}` } });
      await callJson(relay, 'POST', '/mindmap-task', { body: { op, task: { instance: task.instance, id: task.id }, map: { instance: found.map_instance, map, topic, title } } });
    } catch (error) {
      const what = op === 'link' ? 'was not given its way back to the topic' : 'still has its way back to the topic';
      ctx.stderr.write(`Warning: task ${task.id} ${what} (${error.message})\n`);
    }
  }

  async function topicAdd(ctx, argv) {
    const { flags, positional } = parseArgs(argv, { values: ['note', 'link', 'task', 'before', 'after'] });
    if (positional.length < 3) throw usage('Usage: tcli mindmap topic add <map> <parent> <text...> [--note N] [--link URL] [--task ID] [--before T|--after T] [--json]');
    const text = positional.slice(2).join(' ').trim();
    if (!text) throw usage('The topic text is empty');
    const link = flags.link ? cleanLink(flags.link) : '';
    const note = flags.note || '';
    const relay = ctx.relay();
    const { id } = await resolveMap(relay, positional[0]);
    const mods = await modules();
    const named = flags.task === undefined || flags.task === '' ? null : await namedTask(relay, flags.task);
    const task = named ? { instance: named.instance, id: named.id } : null;
    const topicId = mods.doc.newId(); // made once: a repeat after a conflict adds the same topic
    const { saved, record } = await edit(relay, id, doc => {
      const parent = find(entriesOf(doc), positional[1], { label: 'parent topic' });
      const at = placeAmong(parent, flags, 'the new topic');
      insertChild(doc, parent.node, at, { id: topicId, topic: text, ...(note ? { note } : {}), ...(link ? { hyperLink: link } : {}), ...(task ? { task } : {}), children: [] });
    });
    if (task) await linkBack(ctx, relay, 'link', task, id, topicId, record.title);
    return done(ctx, flags, { map: id, id: topicId, revision: saved.revision }, topicId);
  }

  async function topicEdit(ctx, argv) {
    const { flags, positional } = parseArgs(argv, { values: ['text', 'note', 'link', 'task'] });
    if (positional.length !== 2) throw usage('Usage: tcli mindmap topic edit <map> <topic> [--text T] [--note N] [--link URL] [--task ID] [--json]');
    if (flags.text === undefined && flags.note === undefined && flags.link === undefined && flags.task === undefined) throw usage('Give --text, --note, --link or --task (an empty --note, --link or --task removes it)');
    const text = flags.text === undefined ? undefined : String(flags.text).trim();
    if (text === '') throw usage('--text cannot be empty');
    const link = flags.link === undefined || flags.link === '' ? flags.link : cleanLink(flags.link);
    const relay = ctx.relay();
    const { id } = await resolveMap(relay, positional[0]);
    const named = flags.task === undefined || flags.task === '' ? null : await namedTask(relay, flags.task);
    const task = named ? { instance: named.instance, id: named.id } : null;
    let previous = null;
    const { saved, result, record } = await edit(relay, id, doc => {
      const entry = find(entriesOf(doc), positional[1]);
      previous = entry.node.task || null;
      if (flags.task !== undefined) { if (task) entry.node.task = task; else delete entry.node.task; }
      if (text !== undefined) entry.node.topic = text;
      if (flags.note !== undefined) { if (flags.note === '') delete entry.node.note; else entry.node.note = flags.note; }
      if (link !== undefined) { if (link === '') delete entry.node.hyperLink; else entry.node.hyperLink = link; }
      return entry.node.id;
    });
    if (flags.task !== undefined) {
      const same = previous && task && previous.instance === task.instance && previous.id === task.id;
      if (previous && !same) await linkBack(ctx, relay, 'unlink', previous, id, result, record.title);
      if (task) await linkBack(ctx, relay, 'link', task, id, result, record.title);
    }
    return done(ctx, flags, { map: id, id: result, revision: saved.revision }, `Edited [${result}]`);
  }

  async function topicMove(ctx, argv) {
    const { flags, positional } = parseArgs(argv, { values: ['before', 'after'] });
    if (positional.length !== 3) throw usage('Usage: tcli mindmap topic mv <map> <topic> <new parent> [--before T|--after T] [--json]');
    const relay = ctx.relay();
    const { id } = await resolveMap(relay, positional[0]);
    const { saved, result } = await edit(relay, id, doc => {
      const entries = entriesOf(doc);
      const moved = find(entries, positional[1]);
      if (!moved.parent) throw usage('The root topic cannot be moved');
      const target = find(entries, positional[2], { label: 'new parent' });
      if (entriesOf({ nodeData: moved.node }).some(entry => entry.node === target.node)) throw usage('A topic cannot be moved into its own branch');
      const sameParent = target.node === moved.parent;
      let at = placeAmong(target, flags, 'the moved topic');
      if (flags.before !== undefined || flags.after !== undefined) {
        const ref = (target.node.children || [])[at - (flags.after !== undefined ? 1 : 0)];
        if (ref === moved.node) throw usage('--before and --after must name another topic than the one moved');
      }
      removeChild(doc, moved.parent, moved.index);
      if (sameParent && moved.index < at) at -= 1; // the children closed the gap
      insertChild(doc, target.node, at, moved.node);
      return { id: moved.node.id, parent: target.node.id };
    });
    return done(ctx, flags, { map: id, ...result, revision: saved.revision }, `Moved [${result.id}] under [${result.parent}]`);
  }

  async function topicRemove(ctx, argv) {
    const { flags, positional } = parseArgs(argv, { bools: ['yes'] });
    if (positional.length !== 2) throw usage('Usage: tcli mindmap topic rm <map> <topic> --yes');
    if (!flags.yes) throw usage('rm needs --yes: it removes the topic and everything under it (add --yes after the user said yes)');
    const relay = ctx.relay();
    const { id } = await resolveMap(relay, positional[0]);
    const { saved, result } = await edit(relay, id, doc => {
      const entry = find(entriesOf(doc), positional[1]);
      if (!entry.parent) throw usage('The root topic cannot be removed; delete the map with tcli mindmap rm');
      const count = countTopics(entry.node);
      removeChild(doc, entry.parent, entry.index);
      return { id: entry.node.id, removed: count };
    });
    return done(ctx, flags, { map: id, ...result, revision: saved.revision }, `Removed [${result.id}]${result.removed > 1 ? ` and ${result.removed - 1} below it` : ''}`);
  }

  // ---- Sessions (docs/design/mind-map-session-links.md) ----

  async function topicBind(ctx, argv) {
    const { flags, positional } = parseArgs(argv);
    if (positional.length !== 3) throw usage('Usage: tcli mindmap topic bind <map> <topic> <session> [--json]');
    const relay = ctx.relay();
    const { id } = await resolveMap(relay, positional[0]);
    const found = await callJson(relay, 'GET', '/mindmap-sessions/resolve', { query: { target: positional[2] } });
    const session = { instance: found.instance, task: found.task, terminal: found.terminal };
    const { saved, result } = await edit(relay, id, doc => {
      const entry = find(entriesOf(doc), positional[1]);
      entry.node.session = session;
      return entry.node.id;
    });
    const name = [found.task_title, found.name].filter(Boolean).join(' / ');
    return done(ctx, flags, { map: id, id: result, session, revision: saved.revision }, `Bound [${result}] to ${found.engine}/${found.task}:${found.terminal}${name ? ` (${oneLine(name)})` : ''}`);
  }

  async function topicUnbind(ctx, argv) {
    const { flags, positional } = parseArgs(argv);
    if (positional.length !== 2) throw usage('Usage: tcli mindmap topic unbind <map> <topic> [--json]');
    const relay = ctx.relay();
    const { id } = await resolveMap(relay, positional[0]);
    const { saved, result } = await edit(relay, id, doc => {
      const entry = find(entriesOf(doc), positional[1]);
      if (!entry.node.session) throw usage('That topic has no session of its own');
      delete entry.node.session;
      return entry.node.id;
    });
    return done(ctx, flags, { map: id, id: result, revision: saved.revision }, `Unbound [${result}]`);
  }

  // The topics from the root to `node`.
  function pathOf(doc, node) {
    const walk = (at, above) => {
      if (at === node) return [...above, at];
      for (const child of at.children || []) { const found = walk(child, [...above, at]); if (found) return found; }
      return null;
    };
    return walk(doc.nodeData, []);
  }

  // Sets or clears sent marks. `marks`: a Map of topic id -> { at } | null; `onlyAt`: only a mark of that send is changed.
  async function setSent(relay, id, marks, onlyAt = null) {
    await edit(relay, id, doc => {
      for (const { node } of entriesOf(doc)) {
        if (!marks.has(node.id) || (onlyAt && (!node.sent || node.sent.at !== onlyAt))) continue;
        if (marks.get(node.id)) node.sent = marks.get(node.id); else delete node.sent;
      }
    });
  }

  async function topicSend(ctx, argv) {
    const { flags, positional } = parseArgs(argv, { values: ['text'], bools: ['with-subtopics', 'yes'] });
    if (positional.length !== 2) throw usage('Usage: tcli mindmap topic send <map> <topic> [--with-subtopics] [--text T] --yes');
    const relay = ctx.relay();
    const { id } = await resolveMap(relay, positional[0]);
    const mods = await modules();
    const record = await readMap(relay, id);
    const doc = docOf(mods, record);
    const entry = find(entriesOf(doc), positional[1]);
    const bound = mods.send.boundTopic(pathOf(doc, entry.node));
    if (!bound) throw usage('No session is bound to this topic or above it (tcli mindmap topic bind)');
    const built = mods.send.buildMessage(entry.node, { mode: 'topic', subtopics: Boolean(flags['with-subtopics']) });
    const text = flags.text === undefined ? built.text : String(flags.text);
    if (!text.trim()) throw usage('There is nothing to send: the message is empty');
    if (text.length > mods.send.SEND_MAX) throw usage(`The message is ${text.length} characters; at most ${mods.send.SEND_MAX}`);
    const ref = bound.session;
    const target = `${ref.instance}/${ref.task}:${ref.terminal}`;
    if (!flags.yes) throw usage(`Not sent. It would send to ${target}, bound to "${oneLine(bound.topic)}":\n\n${text}\n\nAdd --yes after the user said yes.`);
    let run = await callJson(relay, 'POST', '/mindmap-sessions/send', { body: { target: ref, text, map_title: record.title, topic_text: oneLine(bound.topic) } });
    const notSent = () => new CliError(`Not sent to ${target}: ${run.reason || run.state}`, EXIT.server, { error: 'SESSION_NOT_SENT', message: run.reason || run.state });
    if (run.state === 'failed' || run.state === 'cancelled') throw notSent();
    // The marks are set once the message is accepted, and taken back when its delivery fails.
    const at = new Date().toISOString();
    const previous = new Map();
    for (const { node } of entriesOf(doc)) if (built.ids.includes(node.id)) previous.set(node.id, node.sent || null);
    await setSent(relay, id, new Map(built.ids.map(topic => [topic, { at }])));
    const runId = run.run_id || run.id;
    if (run.state === 'waiting') ctx.stderr.write('Waiting for the session to be free...\n');
    while (run.state === 'waiting') run = await callJson(relay, 'GET', `/mindmap-sessions/runs/${encodeURIComponent(runId)}`, { query: { wait: '25' }, timeoutMs: 40_000 });
    if (run.state !== 'sent') {
      await setSent(relay, id, previous, at);
      throw notSent();
    }
    return done(ctx, flags, { map: id, id: entry.node.id, state: 'sent', target, marked: built.ids }, `Sent to ${target}`);
  }

  const TOPIC_COMMANDS = { add: topicAdd, edit: topicEdit, mv: topicMove, rm: topicRemove, bind: topicBind, unbind: topicUnbind, send: topicSend };
  const COMMANDS = { list, show, create, rename, rm: remove, export: exportMap };

  async function run(commandName, rest, ctx) {
    if (rest.includes('--help') || rest.includes('-h')) { ctx.stdout.write(HELP); return EXIT.ok; }
    if (commandName === 'topic') {
      const [sub, ...args] = rest;
      if (!sub) throw usage(`Usage: tcli mindmap topic <${Object.keys(TOPIC_COMMANDS).join('|')}> ...; see tcli mindmap help`);
      if (!TOPIC_COMMANDS[sub]) throw usage(`Unknown command "mindmap topic ${sub}"; see tcli mindmap help`);
      return TOPIC_COMMANDS[sub](ctx, args);
    }
    if (!Object.prototype.hasOwnProperty.call(COMMANDS, commandName)) throw usage(`Unknown command "mindmap ${commandName}"; see tcli mindmap help`);
    return COMMANDS[commandName](ctx, rest);
  }

  return { help: HELP, run };
}

module.exports = { createMindmapGroup, HELP, renderTree, entriesOf, findTopic, offlineBanner, cacheBanner };
