"""Rebuild batch fingerprints from the private index. Only counts and digests leave this machine."""
import csv, sys, json, hashlib, collections
groups = collections.defaultdict(list)
with open(sys.argv[1], newline='') as stream:
    for row in csv.DictReader(stream):
        folder, batch, key = row['object'].split('/')
        assert folder == 'photos-3c1da1beeae41027b73d5aa8e9b4ec4c5dc83ad7'
        assert batch == key[:2]
        groups[batch].append(':'.join([key, row['size'], row['crc32c']]))
assert len(groups) == 256
print(json.dumps({key: dict(count=len(rows), digest=hashlib.sha256('\n'.join(sorted(rows)).encode()).hexdigest())
                  for key, rows in groups.items()}, sort_keys=True, indent=2))
