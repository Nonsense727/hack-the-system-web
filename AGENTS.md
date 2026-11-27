# Rules for coding agents (Claude, Codex, ...) in this repo

- Never commit `.env`, tokens or anything under `data/`. Read the HF token only from `.env` / environment.
- Never print or log `HF_TOKEN`.
- Never show person-level data (names of private individuals, citizen register numbers). Company names and
  7-digit company register numbers are fine. The backend already scrubs the bundle; don't undo that.
- Data shape changes: add a query file in `queries/` or change `server/dashboard.py`. If a column is missing,
  open a "Data request" issue in the backend repo (Nonsense727/hack-the-system); never fetch raw data here.
- Run `make check` before pushing. Push to a branch, not to `main`: CI merges green branches automatically.
- Code, comments, docs and commit messages are in English. User-facing UI text stays in `web/i18n/mn.json`.
