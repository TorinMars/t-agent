#!/usr/bin/env python3
"""Put together the engine data both apps ship, from the fetched pins.

Usage: python3 -I apps/input-shared/assemble.py <new folder>

<folder>/shared/  librime's shared data folder: rime-ice of the pinned version,
                  without the schemas T-Input does not offer.
<folder>/user/    files to copy into librime's user data folder before deploying:
                  T-Input's *.custom.yaml patches (apps/input-shared/rime/).

The folder must not exist yet. Run apps/input-shared/fetch.py rime-ice first.
"""

import fnmatch
import json
import os
import shutil
import sys

SHARED = os.path.dirname(os.path.abspath(__file__))
VENDOR = os.path.abspath(os.environ.get("T_INPUT_VENDOR") or os.path.expanduser("~/.local/share/t-agent/input-vendor"))
# The Android app downloads the release itself and leaves out the same files (apps/android/rime/.../Dictionary.kt).
LEFT_OUT = ("squirrel.yaml", "weasel.yaml", "double_pinyin*", "t9.schema.yaml", ".t-input-pin")


def left_out(_folder, names):
    return [name for name in names if any(fnmatch.fnmatch(name, pattern) for pattern in LEFT_OUT)]


def main(argv):
    if len(argv) != 1:
        sys.exit(__doc__)
    out = os.path.abspath(argv[0])
    with open(os.path.join(SHARED, "pins.json")) as handle:
        version = json.load(handle)["rime-ice"]["version"]
    source = os.path.join(VENDOR, "rime-ice", version)
    if not os.path.isfile(os.path.join(source, ".t-input-pin")):
        sys.exit("rime-ice %s is not fetched: python3 -I apps/input-shared/fetch.py rime-ice" % version)
    os.makedirs(out)
    shutil.copytree(source, os.path.join(out, "shared"), ignore=left_out)
    shutil.copytree(os.path.join(SHARED, "rime"), os.path.join(out, "user"))


if __name__ == "__main__":
    main(sys.argv[1:])
