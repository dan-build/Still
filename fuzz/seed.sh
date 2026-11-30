#!/bin/sh
# Seeds each fuzz target's corpus from the committed fixtures.
set -eu
cd "$(dirname "$0")"
mkdir -p corpus/v2_file corpus/blobs corpus/lists corpus/dates
cp ../fixtures/vault-v2/vault.json corpus/v2_file/golden.json
cp ../fixtures/vault-v2-real/vault.json corpus/v2_file/real.json
# Every blob, list and date in the v1 fixtures, one per file.
python3 - <<'PY'
import json, pathlib
n = 0
for path in ["../fixtures/vault-v1/vault.json", "../fixtures/vault-v1-real/vault.json"]:
    values = json.loads(pathlib.Path(path).read_text())
    for key in ["still-encrypted-master-key", "still-salt"]:
        if key in values:
            n += 1
            pathlib.Path(f"corpus/blobs/{n}").write_text(values[key])
    for key in ["still-lenses", "still-recycle-bin"]:
        if key not in values:
            continue
        n += 1
        pathlib.Path(f"corpus/lists/{n}").write_text(values[key])
        for lens in json.loads(values[key]):
            for field in ["createdAt", "deletedAt"]:
                if isinstance(lens.get(field), str):
                    n += 1
                    pathlib.Path(f"corpus/dates/{n}").write_text(lens[field])
            n += 1
            pathlib.Path(f"corpus/blobs/{n}").write_text(lens["encryptedMasterKey"])
            for item in lens.get("items", []):
                n += 1
                pathlib.Path(f"corpus/blobs/{n}").write_text(item["encryptedValue"])
print(f"seeded {n} inputs")
PY
