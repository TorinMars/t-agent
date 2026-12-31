'use strict';
// The help of `tcli oss`: the first screen (HELP: the commands, the key format, the rule of each command, the errors) and the topics of
// `tcli oss help <topic>` (safety, links, large). The tcli skill (rules/skills/tcli/SKILL.md) is only an index; everything an agent must know before its first
// `oss` command is here ("Help topics and the two skills" in docs/design/tcli.md). Every line is at most 50 columns (a phone terminal).
// Node built-ins only; scripts/tcli.js passes the list limit, which is part of the text.

function ossHelp({ listAllLimit }) {
  const HELP = `tcli oss: objects in the OSS bucket of
"Image and file upload" (keys are relative to
the bucket root)

Usage: tcli oss <command> [options]

Commands
  ls [prefix]            list one level
    --recursive          every key below prefix
    --all                follow pages (up to
                         ${listAllLimit} objects)
    --max N              objects per page (100)
    --marker M           start after key M
  stat <key>             size, type, metadata
  get <key>              download to ./<name>
    -o <file>            save as <file>
    -o -                 write to stdout
    --force              overwrite a file
  put <file> [key]       upload (key: file name)
    --prefix P           put the key under P/
    --content-type T     default: from the name
  cp <src> <dst>         copy an object
  mv <src> <dst>         move (copy, then delete)
  rm <key...> --yes      delete objects
  url <key>              a signed download URL
    --expires S          seconds (3600; 60 to
                         604800)
  local-status           files this computer
                         keeps, and backup
  local-copy             copy the bucket's
                         uploads to this
                         computer
  local-backup           back up to the bucket
                         now
  local-restore          bring missing files
                         back from the backup

Options
  --json                 print the JSON answer

Keys
  A key is the name of an object, relative to
  the root of the bucket, with / between folder
  names: agent/2026-11-12/report.pdf
  No leading /. A "folder" is only a key prefix
  that ends with /. The "Object path prefix" of
  the upload settings is not added: write the
  full key.

Examples
  tcli oss ls agent/ --recursive --max 50 --json
  tcli oss stat agent/2026-11-12/report.pdf
  tcli oss get agent/2026-11-12/report.pdf \\
    -o ./report.pdf
  tcli oss put ./chart.png \\
    agent/2026-11-12/chart.png
  tcli oss cp agent/2026-11-12/chart.png \\
    shared/chart.png
  tcli oss rm agent/2026-11-12/old.png --yes
  tcli oss url agent/2026-11-12/report.pdf \\
    --expires 604800

Each command
  ls    --all only when you need every entry;
        --json for scripts.
  stat  exit 3: no such object.
  get   always give -o <file> or -o -; print
        only small text files. A local file is
        not overwritten unless you add --force:
        use it only for a file you made
        yourself in this conversation, or when
        the user said so.
  put   prints the key and a URL: give the user
        both. Without a key the file name is
        used. An existing key is replaced.
  cp, mv  work inside the bucket and replace an
        existing target; mv removes the source.
  rm    takes one or more keys. Without --yes
        nothing is deleted, and a deleted
        object cannot be brought back.
  url   a signed link that works for a set
        time (help links).
  local-*  only when the user asks. They run on
        this computer, print counts, delete
        nothing and never overwrite a file.

Before you change anything
  Delete, overwrite and move only after the user
  said yes to this exact change, after you
  showed them the keys. Check a target with stat
  first (exit 3: it is free). Never delete a
  whole prefix. New uploads go to a new dated
  key. Read the rules: tcli oss help safety.

Errors
  OSS_NOT_CONFIGURED (409): upload is not set
  up. Tell the user: "Set it up in T-Agent:
  Settings → Alibaba Cloud (OSS) or Tencent
  Cloud (COS)." Do not ask them for keys.
  OSS_AGENT_ACCESS_OFF (403, exit 2): the user
  turned agent access off. Tell the user:
  "Turn on 'Let agent sessions manage OSS
  files (tcli)' in Settings → Alibaba Cloud."
  Do not try another way.
  Exit 2 without that code: not in a T-Agent
  terminal; ask the user to run the session in
  one.

Limits: uploads up to 1 GiB, downloads up to
2 GiB, also through a service link tunnel (an
older linked T-Agent takes 64 MiB uploads).
Types a browser would run as a page (HTML,
SVG, XML, JS, CSS) are stored as
application/octet-stream.

More: tcli oss help <topic>
  safety  the rules for deleting, overwriting,
          moving, uploading and credentials
  links   which link to give the user
  large   big files and folders
`;

  const SAFETY = `tcli oss help safety: safe practice

"Confirmation" means the user said yes in
this conversation to this exact change, after
you showed them the keys.
1. Never delete without confirmation. List
   the keys and ask, then run rm with exactly
   those keys and --yes. Never delete a whole
   prefix because it "looks like" old files.
2. Never overwrite without confirmation.
   Before put, cp or mv to a key, check it
   with stat: exit 3 means it is free. If it
   exists, ask, or choose a new key.
3. Never move without confirmation: a move
   breaks old links. Copying to a free key is
   safe.
4. New uploads go to a new, dated key unless
   the user named a key:
   agent/<YYYY-MM-DD>/<file name> (date from
   date +%F), with simple names: letters,
   digits, - _ .
5. ls, stat, get and url change nothing.
6. Never try to read T-Agent's configuration
   or credentials: not its data folder, its
   database, the server's environment
   variables or the OSS console. If a command
   fails, report the error; do not work
   around it with other tools or another
   access key.
7. Do not upload secrets, keys, .env files or
   private data unless the user asked for
   that exact file.
`;

  const LINKS = `tcli oss help links: which link to give

- The URL that put prints works at once. With a
  "Public HTTPS address" in the upload settings
  it is a plain public address; otherwise it is
  a signed link (Expires and Signature in it)
  that expires.
- Use url for a link that works for a set time,
  for a private bucket, or when a link has
  expired. Say when it expires. Never build
  links from the bucket name or region.
- Anyone with a link can open the file: ask
  before you share links to private files
  outside this conversation.
`;

  const LARGE = `tcli oss help large: big files and folders

Transfers go through the T-Agent server and can
be slow. Tell the user before a file over about
100 MB, and run one big transfer at a time.

For a folder, pack it first (tar -czf
site.tar.gz site/) or upload the files into one
dated prefix.

Never print a large or binary file: use get -o
<file>, not -o -.
`;

  const TOPICS = { safety: SAFETY, links: LINKS, large: LARGE };
  return { HELP, TOPICS, TOPIC_NAMES: Object.keys(TOPICS) };
}

module.exports = { ossHelp };
