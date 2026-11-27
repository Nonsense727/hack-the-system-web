"""Download the data bundle from the private Hugging Face dataset into data/<version>/.

Needs a Hugging Face token with read access to the dataset, in .env (HF_TOKEN=...) or the
environment. Every file is checked against the sha256 in manifest.json before the old bundle is
replaced, so a failed download never leaves you with half a bundle.
Run: python scripts/pull_data.py [--revision <hf commit>]
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import pathlib
import shutil
import sys

ROOT = pathlib.Path(__file__).resolve().parents[1]
DEFAULT_DATASET = "Nonsense727/hack-the-system-data"


def load_env(path: pathlib.Path = ROOT / ".env") -> None:
    """Minimal .env reader (KEY=VALUE lines); real environment variables win."""
    if not path.is_file():
        return
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if line and not line.startswith("#") and "=" in line:
            key, value = line.split("=", 1)
            os.environ.setdefault(key.strip(), value.strip().strip('"').strip("'"))


def sha256(path: pathlib.Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--revision", help="HF dataset commit to pin (default: latest)")
    args = parser.parse_args()
    load_env()
    token = os.environ.get("HF_TOKEN", "").strip()
    dataset = os.environ.get("HF_DATASET", DEFAULT_DATASET)
    version = os.environ.get("API_VERSION", "v1")
    if not token:
        if (ROOT / "data" / version / "manifest.json").is_file():
            print(f"No HF_TOKEN needed: data/{version} is already in the repo and CI keeps it fresh. "
                  "Run `git pull` to get the latest data.")
            return
        sys.exit("No data in data/ and no HF_TOKEN. Run `git pull`, or set HF_TOKEN in .env (see README).")

    from huggingface_hub import hf_hub_download
    from huggingface_hub.errors import GatedRepoError, RepositoryNotFoundError

    stage = ROOT / "data" / f".{version}.download"
    shutil.rmtree(stage, ignore_errors=True)

    def fetch(name: str) -> pathlib.Path:
        return pathlib.Path(hf_hub_download(dataset, f"api/{version}/{name}", repo_type="dataset", token=token,
                                            revision=args.revision, local_dir=stage))

    try:
        manifest = json.loads(fetch("manifest.json").read_text(encoding="utf-8"))
    except (RepositoryNotFoundError, GatedRepoError):
        sys.exit(f"No access to {dataset}. Check that your token has read access to this private dataset.")
    for name, meta in manifest["files"].items():
        path = fetch(name)
        if sha256(path) != meta["sha256"]:
            sys.exit(f"{name}: checksum mismatch — nothing replaced. Try again.")
        print(f"  {name:22} {meta['bytes'] / 1e6:6.1f} MB  ok")
    target = ROOT / "data" / version
    shutil.rmtree(target, ignore_errors=True)
    (stage / "api" / version).rename(target)
    shutil.rmtree(stage, ignore_errors=True)
    rows = ", ".join(f"{k} {v:,}" for k, v in manifest.get("rows", {}).items())
    print(f"data/{version}: generated {manifest['generated_at']} from backend "
          f"{manifest.get('backend_commit', '')[:7]}\n  {rows}")


if __name__ == "__main__":
    main()
