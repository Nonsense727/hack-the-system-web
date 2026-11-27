# Team setup (first day)

## 1. Accept access
- GitHub: accept the invitations to `Nonsense727/hack-the-system-web` (write) and `Nonsense727/hack-the-system` (backend).
- Hugging Face: get the **read-only** token for the private dataset from the backend owner over a private
  channel (DM), not in an issue, PR, commit or group chat.

## 2. Run it
```bash
git clone https://github.com/Nonsense727/hack-the-system-web.git && cd hack-the-system-web
make setup                 # creates .venv and .env
# open .env and set HF_TOKEN=<the token>
make pull                  # real data into data/v1 (~25 MB)
make dev                   # http://127.0.0.1:8765/ and /api/v1/docs
```
No token yet? `make demo` runs everything on synthetic data.

## 3. Daily loop
```bash
git switch main && git pull
git switch -c <your-branch>        # or keep reusing one branch
# edit web/, queries/, server/ ...
make check
git push -u origin <your-branch>   # CI tests it; green = merged into main automatically
```
When the backend publishes new data, run `make pull` again. When the contract changes, the
`Sync data contract` workflow updates `contract/schema.json` on main; `git pull` to get it.

## 4. Where to change what
| I want to... | Do this |
|---|---|
| change the look / UI text | `web/*.js`, `web/*.css`, `web/i18n/mn.json` |
| get different fields or filters | query parameters on `/api/v1/datasets/<name>` |
| a new combined/aggregated endpoint | add `queries/<name>.sql` |
| change a dashboard response | `server/dashboard.py` |
| a column the bundle doesn't have | "Data request" issue in the backend repo |
