"""Update contract/schema.json from the latest published bundle (used by the sync-contract workflow).

Prints and writes `changed=true|false` to $GITHUB_OUTPUT. Without HF_TOKEN it does nothing and
exits 0, so forks and fresh clones never fail on it.
Run: python scripts/sync_contract.py
"""
from __future__ import annotations

import json
import os
import pathlib
import sys
import tempfile

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
from pull_data import DEFAULT_DATASET, ROOT, load_env  # noqa: E402

CONTRACT = ROOT / "contract/schema.json"


def output(changed: bool) -> None:
    print(f"changed={str(changed).lower()}")
    if os.environ.get("GITHUB_OUTPUT"):
        with open(os.environ["GITHUB_OUTPUT"], "a") as f:
            f.write(f"changed={str(changed).lower()}\n")


def main() -> None:
    load_env()
    token = os.environ.get("HF_TOKEN", "").strip()
    if not token:
        print("::warning::HF_TOKEN secret is not set; skipping contract sync")
        return output(False)
    from huggingface_hub import hf_hub_download
    version = os.environ.get("API_VERSION", "v1")
    with tempfile.TemporaryDirectory() as tmp:
        path = hf_hub_download(os.environ.get("HF_DATASET", DEFAULT_DATASET), f"api/{version}/schema.json",
                               repo_type="dataset", token=token, local_dir=tmp)
        latest = json.loads(pathlib.Path(path).read_text(encoding="utf-8"))
    current = json.loads(CONTRACT.read_text(encoding="utf-8"))
    if latest == current:
        return output(False)
    CONTRACT.write_text(json.dumps(latest, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    before, after = set(current["datasets"]), set(latest["datasets"])
    print(f"datasets added {sorted(after - before)} removed {sorted(before - after)}")
    return output(True)


if __name__ == "__main__":
    main()
