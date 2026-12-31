# The server API of the file editor

Part of the design index: [DESIGN.md](../../DESIGN.md).

**In this file:** The server API of the file editor: stat, file names, search, Java definition, git status and base, trash and restore, their limits, how git and rg are run, the capabilities.

The routes the editor page needs beside list, read, write, create, rename and delete ("Files API and safety" in `docs/design/architecture-overview.md`). All are under `<files>` on the three mounts of `routes/task-files.js`: local `/api/tasks/:id/files`, Engine `/v1/tasks/:id/files`, proxy `/api/remote-servers/:id/tasks/:taskId/files`. The path rules are those of the files API: paths relative to the working directory, no absolute path, no `..`, symbolic links never followed. The reads need `files:read` on the Engine, trash and restore `files:write`. `?terminal=` works on the reads, `POST /stat` and `POST /definition` included; writes use the task's working directory.

## Capabilities

`/v1/info` lists `files:stat`, `files:names`, `files:search`, `files:java-definition`, `files:git` and `files:trash`. The proxy asks for the capability first and answers 501 without sending anything: `FILE_STAT_UNSUPPORTED`, `FILE_NAMES_UNSUPPORTED`, `FILE_SEARCH_UNSUPPORTED`, `JAVA_DEFINITION_UNSUPPORTED`, `FILE_GIT_UNSUPPORTED`, `FILE_TRASH_UNSUPPORTED`. `DELETE` with `trash` is held back the same way: an older Engine would ignore the field and delete for good. The local Engine always has all of them.

## Routes

**Stat.** `POST <files>/stat` `{ paths }` (at most 200, else 400 `FILE_STAT_TOO_MANY`) → `{ files: [{ path, exists, type, size, mtime_ms, revision }] }` in the order asked. `type` is `file`, `dir`, `link` or `other`. `revision` is that of `GET /content`; null for a folder, a link, a file over 5 MiB or one that is not text. A missing path, and one that goes through a link or a file, is `exists: false` with the other values null. An invalid path refuses the whole request (400 `FILE_PATH_INVALID`, `FILE_ROOT_PROTECTED` for the root). A revision is remembered per device, inode, size, mtime and ctime once the file is 2 s old.

**File names.** `GET <files>/names?q=&limit=` → `{ files: [{ path }], truncated }`, `limit` 50 by default, at most 200. `q` matches when its characters (white space left out, any case) appear in the path in order. Order: the file name equals `q`, starts with it, contains it, has its characters in order, the path contains it, the rest; then the shorter path. An empty `q` gives the most recently changed files.

**Search.** `GET <files>/search?q=&regex=0|1&case=0|1&word=0|1&include=&exclude=&limit=` → `{ matches: [{ path, line, column, length, text, text_offset? }], files, truncated, limited_by }`. `files` is the number of files that have matches. `line` and `column` count from 1; `column` and `length` are UTF-16 units, as the editor counts. A line over 400 characters is cut around the match; `text_offset` is where `text` starts in the line, so the match begins at `column - 1 - text_offset` of `text`. A match does not cross lines, and an empty one is left out. The pattern is a JavaScript regular expression (with the `u` flag when it allows it) on every Engine; one that does not compile, an empty `q` or one over 1000 characters is 400 `SEARCH_PATTERN_INVALID`. `word` means no letter, digit or `_` beside the match. Matches are ordered by path, then line.

`include` and `exclude` are comma-separated globs relative to the working directory (`*`, `**`, `?`, `{a,b}`). A glob without a slash matches a name at any depth; one that matches a folder takes what is inside. A leading `/`, `..` or `\` is 400 `FILE_PATH_INVALID`.

Limits: `limit` 2000 by default, at most 5000 (`limited_by: 'matches'`); 20 000 files read, 200 000 listed (`'files'`); 8 s (`'time'`, with the matches found until then). Files over 1 MiB, files that are not text (the rules of `GET /content`) and links are skipped. A `limit` that is not a positive number is 400 `FILE_LIMIT_INVALID`.

**Java definition.** `POST <files>/definition` `{ path, line, column, content? }` → `{ definitions: [{ path, line, column, end_column, kind, name }], limited_by? }`. `kind` is `class`, `interface`, `enum`, `record`, `annotation`, `method`, `constructor`, `field`, `enum-constant`, `record-component` or `variable` (a local or a parameter). Only `.java` (400 `DEFINITION_UNSUPPORTED`); `line` and `column` from 1 (400 `FILE_POSITION_INVALID`); `content` is the unsaved text (at most 5 MiB), and with it the file need not exist yet. The parser and resolver are those of the VS Code extension (`plugins/vscode/t-agent-vscode/java/`, [vscode-extension-plugin.md](vscode-extension-plugin.md)); `services/java-definition.js` gives them the working directory. The paths of the `.java` files are listed by a walk (not by `.gitignore`: generated sources are wanted; build output is left out as in the extension), and only the files a name leads to are read. Limits: 1500 files parsed (`limited_by: 'files'`), 2 MiB a file, 10 s (`'time'`). Nothing is kept between requests.

**Git** (read only). `GET <files>/git/status` → `{ repo, branch, detached, files: [{ path, status, old_path? }], truncated }`, `status` one of `modified`, `added`, `deleted`, `renamed`, `untracked`, `conflicted`; staged and unstaged together against HEAD. Paths are relative to the working directory; a repository that starts above it counts, limited to what is under it. A rename from outside is `added`. With a detached HEAD `branch` is the short commit id. At most 2000 files and 8 MiB of git output. Links, nested repositories and submodules are not listed. Without git 501 `GIT_UNAVAILABLE`, after 15 s 504 `GIT_TIMEOUT`, a repository git refuses (another owner) 403 `FILE_FORBIDDEN`.

`GET <files>/git/base?path=` → `{ path, exists, content, binary, too_large }`: the file at HEAD, with LF line ends. `exists: false` for a new file, outside a repository and before the first commit; `content` is null then and for a binary file or one over 5 MiB. A path through a link, or a link at HEAD, is 415 `FILE_UNSUPPORTED`.

**Trash.** `DELETE <files>` `{ path, trash: true }` → `{ success: true, trash_id }` (a folder needs no `recursive`). `POST <files>/restore` `{ trash_id }` → `{ path }`; 409 `FILE_EXISTS` when the place is taken (nothing is replaced), 404 `TRASH_NOT_FOUND` for an unknown or expired id and for a task with another working directory. Folders above the item that are gone are made again.

## The trash

`<data home>/trash/<id>/` (`item` and `record.json`; ids are 32 random hex digits). Kept 7 days. One item at most 200 MiB and 20 000 entries, else 413 `TRASH_TOO_LARGE` (the page then asks before deleting for good); all items at most 1 GiB, the oldest leave first. Expired items are removed at the next trash or restore. On the same disk the item is renamed; on another it is copied (modes, and owners as root) and then removed. Links inside a folder move as links. The trash itself, or a folder that holds it, is refused (400 `FILE_PATH_INVALID`). When the working directory is the home folder the data home lies inside it, and so does the trash.

## The three back ends of search and names

The candidate files come from, in this order: `rg` when the machine has it (`.gitignore` also outside a repository, then without the ignore files above the working directory), else `git ls-files` (tracked and untracked, not ignored) when the folder is in a repository, else a walk in Node with a built-in ignore list (`.git`, `node_modules`, `.hg`, `.svn`, `target`, `build`, `dist`, `out`, `__pycache__`, `.venv`, `venv`, `.gradle`, `.next`, `.cache`; no `.gitignore`). `.git` and `node_modules` are always left out; other hidden files are searched. One matcher in Node reads the candidates, so the answers have one shape and one syntax; with plain text, `rg -l -F` first leaves out the files that cannot match. `TAGENT_FILE_SEARCH_BACKEND` (`rg`, `git`, `walk`) and `TAGENT_RG` are test hooks.

## How git and rg are run

- Search, names and Java definition run in `scripts/file-tools-child.js`, a process of its own: a slow pattern does not hold the server, the process is killed at its time limit plus 2 s, and when the page goes away. When the service runs as root and drops terminals to `TERMINAL_USER` (`lib/terminal-user.js`), it and every `git` run with that user's uid and gid. Stat, trash and restore run in the service, as read and write do.
- Arguments are an array, never a shell string; `--` before paths; literal pathspecs; a time and an output limit; an environment built from nothing (`services/file-run.js`); programs are found by absolute path and never inside the working directory.
- git: `GIT_OPTIONAL_LOCKS=0` (nothing is written), no system or global config (only `core.excludesFile` and `core.autocrlf` are read from the person's), no prompts, no lazy fetch, no protocol. On the command line, which wins over the repository's config: no fsmonitor, hooks, pager, external diff, ssh command or submodules, and every content filter the config names (`filter.<name>.clean`, `smudge`, `process`) is emptied. A filter name with `=` cannot be switched off this way: 403 `FILE_FORBIDDEN`. So a file stored through a filter (Git LFS) can show as modified when only its time changed.
- rg: `--no-config`, so no `--pre` program can be set.

## Not built

No staging, committing, discarding or branch switching; no replace route (the page reads, replaces and saves with the revision); no watching of files (the page asks `stat`); no Java definition into libraries or the JDK; no list of the trash.

Tests: `test/file-editor-api.test.js`, `test/file-search.test.js`, `test/file-git.test.js`, `test/file-trash.test.js`.
