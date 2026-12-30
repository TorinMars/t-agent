#!/usr/bin/env python3
"""Fetch the pinned third-party files of T-Input into a folder of the user.

Usage: python3 -I apps/input-shared/fetch.py [name ...]      (no name: every pin)

Each pin of apps/input-shared/pins.json ends up in <vendor>/<name>/<version>/ (a .txt pin as that one file). An archive is
downloaded into its own new folder, checked against its SHA-256 before anything
reads it, unpacked into a new folder with every member checked, and only then
moved into place. Nothing inside a download is ever run. A git pin is fetched at
its exact commit. <vendor> is ~/.local/share/t-agent/input-vendor; T_INPUT_VENDOR overrides it.
"""

import hashlib
import json
import os
import posixpath
import shutil
import stat
import subprocess
import sys
import tarfile
import tempfile
import urllib.request
import zipfile

SHARED = os.path.dirname(os.path.abspath(__file__))
# Outside the checkout, so that every worktree shares one copy of the downloads (about 1 GB, mostly Boost).
VENDOR = os.path.abspath(os.environ.get("T_INPUT_VENDOR") or os.path.expanduser("~/.local/share/t-agent/input-vendor"))
MARKER = ".t-input-pin"


class FetchError(Exception):
    pass


def safe_name(name):
    """A member path that stays inside the folder it is unpacked into."""
    clean = posixpath.normpath(name)
    if not name or name.startswith("/") or "\\" in name or clean == ".." or clean.startswith("../"):
        raise FetchError("unsafe path in archive: %r" % name)
    return clean


def unpack_zip(archive, into):
    with zipfile.ZipFile(archive) as source:
        for info in source.infolist():
            safe_name(info.filename)
            if stat.S_ISLNK(info.external_attr >> 16):
                raise FetchError("link in zip archive: %r" % info.filename)
        source.extractall(into)


def unpack_tar(archive, into):
    with tarfile.open(archive) as source:
        members = source.getmembers()
        links = set()
        for member in members:
            name = safe_name(member.name)
            if member.issym():
                if member.linkname.startswith("/"):
                    raise FetchError("absolute link in archive: %r" % member.name)
                safe_name(posixpath.join(posixpath.dirname(name), member.linkname))
                links.add(name)
            elif not (member.isfile() or member.isdir()):
                raise FetchError("unsupported member in archive: %r" % member.name)
        # Nothing may be written through a link of the same archive.
        for member in members:
            parts = posixpath.normpath(member.name).split("/")
            if any("/".join(parts[:i]) in links for i in range(1, len(parts))):
                raise FetchError("member below a link: %r" % member.name)
        source.extractall(into, members=members)


def download(url, path, expected):
    digest = hashlib.sha256()
    with urllib.request.urlopen(url, timeout=120) as response, open(path, "xb") as out:
        while True:
            block = response.read(1 << 16)
            if not block:
                break
            digest.update(block)
            out.write(block)
    if digest.hexdigest() != expected:
        os.remove(path)
        raise FetchError("checksum mismatch for %s: %s" % (url, digest.hexdigest()))


def fetch_archive(pin, staging):
    downloads = tempfile.mkdtemp(prefix="download-", dir=VENDOR)
    try:
        archive = os.path.join(downloads, posixpath.basename(pin["url"]))
        print("  downloading " + pin["url"], flush=True)
        download(pin["url"], archive, pin["sha256"])
        if archive.endswith(".txt"):
            shutil.move(archive, os.path.join(staging, posixpath.basename(archive)))
        else:
            (unpack_zip if archive.endswith(".zip") else unpack_tar)(archive, staging)
    finally:
        shutil.rmtree(downloads, ignore_errors=True)


def fetch_git(pin, staging):
    def git(*args):
        subprocess.run(["git", "-c", "core.hooksPath=/dev/null", "-C", staging] + list(args), check=True)

    git("init", "-q")
    print("  fetching %s at %s" % (pin["git"], pin["commit"]), flush=True)
    git("fetch", "-q", "--depth", "1", "--", pin["git"], pin["commit"])
    git("-c", "advice.detachedHead=false", "checkout", "-q", "FETCH_HEAD")


def fetch(name, pin):
    target = os.path.join(VENDOR, name, pin["version"])
    stamp = pin.get("sha256") or pin["commit"]
    marker = os.path.join(target, MARKER)
    if os.path.isfile(marker):
        with open(marker) as handle:
            if handle.read().strip() == stamp:
                print("%s %s: present" % (name, pin["version"]))
                return
    print("%s %s:" % (name, pin["version"]), flush=True)
    os.makedirs(os.path.dirname(target), exist_ok=True)
    staging = tempfile.mkdtemp(prefix="unpack-", dir=VENDOR)
    try:
        (fetch_git if "git" in pin else fetch_archive)(pin, staging)
        with open(os.path.join(staging, MARKER), "w") as handle:
            handle.write(stamp + "\n")
        if os.path.isdir(target):
            shutil.rmtree(target)
        os.rename(staging, target)
    finally:
        if os.path.isdir(staging):
            shutil.rmtree(staging, ignore_errors=True)
    print("  in " + target)


def main(argv):
    with open(os.path.join(SHARED, "pins.json")) as handle:
        pins = json.load(handle)
    unknown = [name for name in argv if name not in pins]
    if unknown:
        raise FetchError("unknown pin: %s (known: %s)" % (", ".join(unknown), ", ".join(pins)))
    os.makedirs(VENDOR, exist_ok=True)
    for name in argv or pins:
        fetch(name, pins[name])


if __name__ == "__main__":
    try:
        main(sys.argv[1:])
    except (FetchError, OSError, subprocess.CalledProcessError) as error:
        sys.exit("fetch failed: %s" % error)
