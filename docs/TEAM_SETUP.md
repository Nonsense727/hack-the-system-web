# Team setup (first day)

## 1. Accept access
Accept the GitHub invitations to `Nonsense727/hack-the-system-web` (write) and `Nonsense727/hack-the-system`
(backend). Nothing else: no token, no `.env`.

## 2. Run it
```bash
git clone https://github.com/Nonsense727/hack-the-system-web.git && cd hack-the-system-web
make start                 # installs on first run; http://127.0.0.1:8765/ and /api/v1/docs
```

## 3. Daily loop (works the same for you or your coding agent)
```bash
git switch main && git pull        # also brings the newest data in data/v1
git switch -c <your-branch>        # or keep reusing one branch
# edit web/, queries/, server/ ...
make check
git push -u origin <your-branch>   # CI tests it; green = merged into main automatically
```

## 4. Where to change what
| I want to... | Do this |
|---|---|
| change the look / UI text | `web/*.js`, `web/*.css`, `web/i18n/mn.json` |
| get different fields or filters | query parameters on `/api/v1/datasets/<name>` |
| a new combined/aggregated endpoint | add `queries/<name>.sql` |
| change a dashboard response | `server/dashboard.py` |
| a column the bundle doesn't have | "Data request" issue in the backend repo |

Don't edit `data/v1/` or `contract/schema.json` by hand: CI overwrites them from the backend.
