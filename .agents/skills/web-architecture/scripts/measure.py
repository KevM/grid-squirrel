"""Read-only architecture indicators for committed TypeScript source trees."""
import argparse
from collections import Counter
import io
import json
import re
import subprocess
import tarfile


def git(*args):
    return subprocess.check_output(["git", *args])


def measure(root, revision):
    commit = git("rev-parse", "--verify", "--end-of-options", revision + "^{commit}").decode().strip()
    data = git("archive", "--format=tar", commit, "--", root)
    sizes = {}
    windows = Counter()
    with tarfile.open(fileobj=io.BytesIO(data)) as archive:
        for entry in archive:
            path = entry.name
            if not entry.isfile() or not path.endswith((".ts", ".tsx")):
                continue
            if re.search(r"\.(test|spec|d)\.tsx?$|/(__tests__|generated|test-utils)/", path):
                continue
            raw = archive.extractfile(entry).read().decode("utf-8").splitlines()
            sizes[path] = len(raw)
            lines = [line.strip() for line in raw
                     if line.strip() and not line.strip().startswith(("//", "*", "import "))]
            windows.update(tuple(lines[i:i + 10]) for i in range(len(lines) - 9))
    if not sizes:
        raise SystemExit(f"No TypeScript source found in {root} at {revision}")
    return {
        "revision": revision, "commit": commit, "source": root,
        "files": len(sizes), "lines": sum(sizes.values()),
        "files_at_least": {n: sum(size >= n for size in sizes.values()) for n in (300, 500, 1000)},
        "ten_line_windows": sum(windows.values()),
        "repeat_windows_beyond_first": sum(windows.values()) - len(windows),
        "largest_files": sorted(sizes.items(), key=lambda pair: -pair[1])[:10],
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", help="Tracked source directory relative to repository root")
    parser.add_argument("revisions", nargs="*", default=["HEAD"])
    args = parser.parse_args()
    print(json.dumps([measure(args.source, rev) for rev in args.revisions], indent=2))
