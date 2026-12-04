#!/usr/bin/env python3
"""Sync the user-level rules and default configuration of Claude Code.

Usage: python3 agent-sync.py [claude|all] [--base URL] [--dry-run] [--verbose]

Two kinds of content are synced (the remote files live in the repository’s rules/ directory):
  Rules   claude/CLAUDE.md      -> only the managed block enclosed by markers is replaced; local content outside it is kept
  Config  claude/settings.json  -> merged recursively (remote keys win, keys that exist only locally are kept, arrays are unioned)

Design constraints:
  - It runs before the tool starts, so it must be fast: conditional requests with ETag, a total time limit of about 5 seconds, and no network access for 10 minutes after a failure;
    when the network fails it falls back to the last cached content and never blocks the tool from starting (exit code is always 0 unless the arguments are wrong).
  - Local overrides: ~/.config/t-agent/overrides/claude/settings.json (the directory can be changed with the environment variable
    T_AGENT_OVERRIDES_DIR). The remote configuration and the override file are merged first (overrides win) and then written to Claude's configuration,
    so remote changes to other keys still take effect and only the keys written here stay fixed at the local value.
  - A corrupted local file (JSON that cannot be parsed) is not overwritten; only a notice is shown.
  - Nothing is written when the content is unchanged; a .t-agent.bak backup is kept before the first modification.
  - Uses only the Python 3.6+ standard library.
"""
import argparse
import json
import os
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request

DEFAULT_BASE = "https://raw.githubusercontent.com/TorinMars/t-agent/main/rules"
FETCH_TIMEOUT = 3
TOTAL_DEADLINE = 5
BACKOFF_SECONDS = 600
FILE_SYNC_MARKER_SUFFIX = ".t-agent-file-sync-managed"
FILE_SYNC_MARKER_TTL = 60
BEGIN = "<!-- t-agent:managed:begin -->"
END = "<!-- t-agent:managed:end -->"
NOTICE = "<!-- Synced remotely by t-agent; do not edit this block by hand. Content outside the block is kept -->"

HOME = os.path.expanduser("~")
CACHE_DIR = os.environ.get("T_AGENT_SYNC_CACHE") or os.path.join(HOME, ".cache", "t-agent-sync")


def overrides_dir():
    return os.environ.get("T_AGENT_OVERRIDES_DIR") or os.path.join(HOME, ".config", "t-agent", "overrides")


def tool_paths(tool):
    """Returns (remote rules path, local rules path, remote config path, local config path)."""
    root = os.environ.get("CLAUDE_CONFIG_DIR") or os.path.join(HOME, ".claude")
    return ("claude/CLAUDE.md", os.path.join(root, "CLAUDE.md"),
            "claude/settings.json", os.path.join(root, "settings.json"))


def managed_by_file_sync(config_path):
    """Node file sync is still managing this file, so the startup script must not rewrite the configuration again."""
    marker = config_path + FILE_SYNC_MARKER_SUFFIX
    try:
        with open(marker, encoding="utf-8") as handle:
            if handle.read() != "t-agent-file-sync\n":
                return False
        return time.time() - os.path.getmtime(marker) < FILE_SYNC_MARKER_TTL
    except OSError:
        return False


# ---------- Fetch remote files ----------
class Fetcher(object):
    def __init__(self, base, offline=False):
        self.base = base.rstrip("/")
        self.offline = offline
        self.backoff_file = os.path.join(CACHE_DIR, "backoff")
        self.results = {}
        self.notes = []

    def _cache(self, rel):
        return os.path.join(CACHE_DIR, rel.replace("/", "__"))

    def _read_cache(self, rel):
        try:
            with open(self._cache(rel), encoding="utf-8") as handle:
                return handle.read()
        except OSError:
            return None

    def _backing_off(self):
        try:
            return time.time() - os.path.getmtime(self.backoff_file) < BACKOFF_SECONDS
        except OSError:
            return False

    def _fetch_one(self, rel):
        cached = self._read_cache(rel)
        if self.offline or self._backing_off():
            self.results[rel] = cached
            return
        request = urllib.request.Request("%s/%s" % (self.base, rel), headers={"User-Agent": "t-agent-sync"})
        try:
            etag = open(self._cache(rel) + ".etag", encoding="utf-8").read().strip()
            if etag and cached is not None:
                request.add_header("If-None-Match", etag)
        except OSError:
            pass
        try:
            with urllib.request.urlopen(request, timeout=FETCH_TIMEOUT) as response:
                text = response.read().decode("utf-8")
                os.makedirs(CACHE_DIR, exist_ok=True)
                with open(self._cache(rel), "w", encoding="utf-8") as handle:
                    handle.write(text)
                with open(self._cache(rel) + ".etag", "w", encoding="utf-8") as handle:
                    handle.write(response.headers.get("ETag", ""))
                self.results[rel] = text
        except urllib.error.HTTPError as error:
            if error.code == 304:
                self.results[rel] = cached
            elif error.code == 404:
                self.results[rel] = None  # the remote has no such file: do not sync, and do not delete the local content
            else:
                self._failed(rel, "HTTP %s" % error.code, cached)
        except (urllib.error.URLError, OSError, ValueError) as error:
            self._failed(rel, str(getattr(error, "reason", error)), cached)

    def _failed(self, rel, why, cached):
        self.results[rel] = cached
        self.notes.append("Cannot fetch %s (%s), %s" % (rel, why, "using the last cache" if cached is not None else "skipped"))
        try:
            os.makedirs(CACHE_DIR, exist_ok=True)
            with open(self.backoff_file, "w") as handle:
                handle.write(str(time.time()))
        except OSError:
            pass

    def fetch_all(self, rels):
        threads = [threading.Thread(target=self._fetch_one, args=(rel,), daemon=True) for rel in rels]
        for thread in threads:
            thread.start()
        deadline = time.time() + TOTAL_DEADLINE
        for thread in threads:
            thread.join(max(0.0, deadline - time.time()))
        for rel in rels:
            if rel not in self.results: # request that timed out: fall back to the cache
                self.results[rel] = self._read_cache(rel)
                self.notes.append("Fetching %s timed out, using the last cache" % rel)
        return self.results


# ---------- Write files ----------
def read_text(path):
    try:
        with open(path, encoding="utf-8") as handle:
            return handle.read()
    except FileNotFoundError:
        return None


def write_text(path, text, default_mode=0o600):
    directory = os.path.dirname(path)
    os.makedirs(directory, exist_ok=True)
    try:
        mode = os.stat(path).st_mode & 0o777
    except FileNotFoundError:
        mode = default_mode
    else:
        backup = path + ".t-agent.bak"
        if not os.path.exists(backup):
            with open(path, "rb") as source, open(backup, "wb") as target:
                target.write(source.read())
            os.chmod(backup, mode)
    handle, temp = tempfile.mkstemp(prefix=".t-agent-", dir=directory)
    try:
        with os.fdopen(handle, "w", encoding="utf-8") as out:
            out.write(text)
        os.chmod(temp, mode)
        os.replace(temp, path)
    except BaseException:
        if os.path.exists(temp):
            os.unlink(temp)
        raise


# ---------- Rules: managed block ----------
def merge_rules(local, remote):
    remote = remote.replace(BEGIN, "").replace(END, "").strip("\n")
    block = "%s\n%s\n%s\n%s" % (BEGIN, NOTICE, remote, END)
    local = local or ""
    start = local.find(BEGIN)
    end = local.find(END, start + len(BEGIN)) if start != -1 else -1
    if start != -1 and end != -1:
        return local[:start] + block + local[end + len(END):]
    prefix = local.rstrip("\n")
    return (prefix + "\n\n" if prefix.strip() else "") + block + "\n"


# ---------- Config: recursive JSON merge ----------
def merge_json(local, remote):
    if isinstance(local, dict) and isinstance(remote, dict):
        for key, value in remote.items():
            local[key] = merge_json(local[key], value) if key in local else value
        return local
    if isinstance(local, list) and isinstance(remote, list):
        return local + [item for item in remote if item not in local]
    return remote


ACTIVITY_MARK = "$TA_HOOK_URL"


def activity_only(group):
    """A hook group made only of T-Agent terminal activity commands (they post to $TA_HOOK_URL)."""
    hooks = group.get("hooks") if isinstance(group, dict) else None
    return bool(hooks) and isinstance(hooks, list) and all(
        isinstance(hook, dict) and isinstance(hook.get("command"), str) and ACTIVITY_MARK in hook["command"] for hook in hooks)


def drop_old_activity_hooks(local_obj, remote_obj):
    """Arrays are unioned, so a changed activity command would run next to its older copy. For every hook event the remote lists, the local
    groups made only of activity commands that the remote no longer has are dropped first: the remote's activity groups replace them
    ("Two waiting kinds" in docs/design/terminals.md). Groups of the person or of other tools are never touched."""
    local_hooks = local_obj.get("hooks") if isinstance(local_obj, dict) else None
    remote_hooks = remote_obj.get("hooks") if isinstance(remote_obj, dict) else None
    if not isinstance(local_hooks, dict) or not isinstance(remote_hooks, dict):
        return local_obj
    for event, wanted in remote_hooks.items():
        groups = local_hooks.get(event)
        if not isinstance(groups, list) or not isinstance(wanted, list) or not any(activity_only(group) for group in wanted):
            continue
        local_hooks[event] = [group for group in groups if not activity_only(group) or group in wanted]
    return local_obj


# ---------- Sync one tool ----------
def sync_json(remote_config, override_text, override_path, config_path, dry_run):
    """Merge the remote JSON (with the local override layered on top) recursively into the local file; returns True if anything changed. Raises ValueError for invalid format."""
    remote_obj = json.loads(remote_config) if remote_config and remote_config.strip() else {}
    if not isinstance(remote_obj, dict):
        raise ValueError("remote %s must be a JSON object" % os.path.basename(config_path))
    if override_text is not None:
        try:
            override_obj = json.loads(override_text)
        except ValueError as error:
            raise ValueError("local override %s is not valid JSON (%s); the configuration was not synced this time" % (override_path, error))
        if not isinstance(override_obj, dict):
            raise ValueError("local override %s must be a JSON object; the configuration was not synced this time" % override_path)
        remote_obj = merge_json(remote_obj, override_obj)
    local = read_text(config_path)
    local_obj = json.loads(local) if local and local.strip() else {}
    if not isinstance(local_obj, dict):
        raise ValueError("local %s is not a JSON object; skipped" % os.path.basename(config_path))
    before = json.dumps(local_obj, sort_keys=True)
    merged_obj = merge_json(drop_old_activity_hooks(local_obj, remote_obj), remote_obj)
    if json.dumps(merged_obj, sort_keys=True) == before and local:
        return False
    if not dry_run:
        write_text(config_path, json.dumps(merged_obj, indent=2, ensure_ascii=False) + "\n")
    return True


def sync_tool(tool, remote_files, dry_run):
    rules_rel, rules_path, config_rel, config_path = tool_paths(tool)
    changed, problems = [], []

    remote_rules = remote_files.get(rules_rel)
    if remote_rules is not None:
        local = read_text(rules_path)
        merged = merge_rules(local, remote_rules)
        if merged != local:
            if not dry_run:
                write_text(rules_path, merged, 0o644)
            changed.append(os.path.basename(rules_path))

    remote_config = remote_files.get(config_rel)
    override_path = os.path.join(overrides_dir(), config_rel)
    override_text = read_text(override_path)
    has_override = override_text is not None and override_text.strip() != ""
    if (remote_config is not None or has_override) and not managed_by_file_sync(config_path):
        try:
            if sync_json(remote_config, override_text if has_override else None, override_path, config_path, dry_run):
                changed.append(os.path.basename(config_path))
        except ValueError as error:
            problems.append("%s: %s" % (os.path.basename(config_path), error))
    return changed, problems


def main():
    parser = argparse.ArgumentParser(description="Sync the user-level rules and configuration of Claude Code")
    parser.add_argument("tool", nargs="?", default="all", choices=["claude", "all"])
    parser.add_argument("--base", default=os.environ.get("T_AGENT_RULES_BASE") or DEFAULT_BASE)
    parser.add_argument("--dry-run", action="store_true", help="only show the files that would change; do not write")
    parser.add_argument("--offline", action="store_true", help="do not use the network, only the cache")
    parser.add_argument("--verbose", action="store_true")
    args = parser.parse_args()

    tools = ["claude"]
    wanted = []
    for tool in tools:
        paths = tool_paths(tool)
        wanted += [paths[0], paths[2]]
    fetcher = Fetcher(args.base, offline=args.offline)
    remote_files = fetcher.fetch_all(wanted)

    for note in fetcher.notes:
        if args.verbose:
            print("[t-agent] " + note, file=sys.stderr)
    for tool in tools:
        try:
            changed, problems = sync_tool(tool, remote_files, args.dry_run)
        except OSError as error:
            changed, problems = [], ["Write failed: %s" % error]
        label = "Claude"
        if changed:
            print("[t-agent] %s synced: %s%s" % (label, ", ".join(changed), " (dry run, nothing written)" if args.dry_run else ""), file=sys.stderr)
        elif args.verbose:
            print("[t-agent] %s is already up to date" % label, file=sys.stderr)
        for problem in problems:
            print("[t-agent] %s %s" % (label, problem), file=sys.stderr)
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except KeyboardInterrupt:
        sys.exit(0)
