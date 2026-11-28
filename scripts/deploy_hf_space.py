"""Deploy the API + dashboard server to a Hugging Face Space (Docker SDK).

Uploads the Dockerfile, server/, web/, queries/, contract/ and the committed data bundle data/v1/ from this
checkout, so run it after `git pull` (that is how new data arrives). The Space builds the image and serves on
port 7860 at https://<owner>-<name>.hf.space.
Needs a Hugging Face token with write access in HF_TOKEN (environment or .env). Never printed.
Run: python scripts/deploy_hf_space.py [--space owner/name]
"""
from __future__ import annotations

import argparse
import os
import pathlib
import tempfile

from huggingface_hub import HfApi

ROOT = pathlib.Path(__file__).resolve().parents[1]
SPACE = "Nonsense727/hack-the-system-api"
CARD = """---
title: Hack the System API
emoji: 🗺️
colorFrom: green
colorTo: gray
sdk: docker
app_port: 7860
pinned: false
---

Read API and dashboard of the land-allocation early-warning system (Hack the System 2026).
Source: GitHub `Nonsense727/hack-the-system-web`. API docs: `/api/v1/docs`.
Risk signals show unusual patterns in public data; they are not proof of wrongdoing.
"""


def token() -> str | None:
    if os.environ.get("HF_TOKEN"):
        return os.environ["HF_TOKEN"]
    env = ROOT / ".env"
    if env.is_file():
        for line in env.read_text(encoding="utf-8").splitlines():
            if line.startswith("HF_TOKEN="):
                return line.split("=", 1)[1].strip().strip('"')
    return None


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--space", default=SPACE)
    args = ap.parse_args()
    tok = token()
    if not tok:
        raise SystemExit("HF_TOKEN is not set (environment or .env)")
    if not (ROOT / "data/v1/manifest.json").is_file():
        raise SystemExit("no data bundle in data/v1 — run `git pull` first")
    api = HfApi(token=tok)
    api.create_repo(args.space, repo_type="space", space_sdk="docker", exist_ok=True)
    with tempfile.TemporaryDirectory() as tmp:
        card = pathlib.Path(tmp) / "README.md"
        card.write_text(CARD, encoding="utf-8")
        api.upload_file(path_or_fileobj=str(card), path_in_repo="README.md", repo_id=args.space, repo_type="space",
                        commit_message="Space card")
    info = api.upload_folder(folder_path=str(ROOT), repo_id=args.space, repo_type="space",
                             allow_patterns=["Dockerfile", ".dockerignore", "server/**", "web/**", "queries/**",
                                             "contract/**", "data/v1/**"],
                             ignore_patterns=["**/__pycache__/**", "**/*.pyc"],
                             delete_patterns=["server/**", "web/**", "queries/**", "contract/**", "data/v1/**"],
                             commit_message="Deploy from hack-the-system-web checkout")
    owner, name = args.space.split("/")
    print(f"uploaded: {info.commit_url if hasattr(info, 'commit_url') else info}")
    print(f"app: https://{owner.lower()}-{name.lower()}.hf.space  (building takes ~2 minutes)")


if __name__ == "__main__":
    main()
