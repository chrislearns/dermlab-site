"""Check the private CSV join. Never write filenames, labels or individual IDs to stdout."""
import csv
import hashlib
import sys
from collections import Counter
from pathlib import Path

REVISION = "3c1da1beeae41027b73d5aa8e9b4ec4c5dc83ad7"


def audit(root):
    if (root / "UPSTREAM_REVISION").read_text().strip() != REVISION:
        raise ValueError("Release mismatch")
    index = root / ".staging" / REVISION / "index.csv"
    matches = {}
    with index.open(newline="", encoding="utf-8") as stream:
        for row in csv.DictReader(stream):
            source = row["source"]
            uid = hashlib.sha256(f"{REVISION}:{source}".encode()).hexdigest()
            if source in matches or not row["object"].startswith(f"photos-{REVISION}/{uid[:2]}/{uid}."):
                raise ValueError("Unexpected source mapping")
            matches[source] = 0
    for split in ("pretrain", "validation"):
        counts = Counter()
        with (root / f"Derm1M_v2_{split}.csv").open(newline="", encoding="utf-8-sig") as stream:
            for row in csv.DictReader(stream):
                source = row["filename"]
                if source in matches:
                    matches[source] += 1
                    counts["matched"] += 1
                else:
                    counts["unmatched"] += 1
        print(split, dict(counts))
    print("photos", len(matches), "no pair", sum(n == 0 for n in matches.values()),
          "one pair", sum(n == 1 for n in matches.values()),
          "multiple pairs", sum(n > 1 for n in matches.values()))


if __name__ == "__main__":
    audit(Path(sys.argv[1]))
