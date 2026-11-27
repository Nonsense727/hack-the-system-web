# hack-the-system-web

Frontend and read API for the **land-allocation early-warning system** (Hack the System: Tech Against
Corruption, 2026). The backend repo ([Nonsense727/hack-the-system](https://github.com/Nonsense727/hack-the-system))
crawls public Mongolian data, computes the risk signals and publishes a privacy-checked **data bundle**.
This repo turns that bundle into a dashboard and an API whose responses you shape yourself.

![Map](docs/screenshots/map-desktop.png)

## Quick start (1 command, no token)

Requirements: Python 3.10+ (3.13 recommended) and git. Node is optional (only for the JS syntax check).

```bash
git clone https://github.com/Nonsense727/hack-the-system-web.git
cd hack-the-system-web
make start      # first run installs .venv, then serves http://127.0.0.1:8765/  (API docs: /api/v1/docs)
```

The real data bundle is committed in `data/v1/` and a CI workflow refreshes it whenever the backend
publishes, so **`git pull` is how you get new data**. No `.env`, no Hugging Face token on your machine.
`make demo` runs on synthetic data instead.

## How the two repos fit together

```
 backend: Nonsense727/hack-the-system                 web: Nonsense727/hack-the-system-web (this repo)
 ┌───────────────────────────────────────┐            ┌──────────────────────────────────────────┐
 │ crawlers -> signals S1..S13 -> risk    │            │ data/v1/  committed bundle (CI refreshes) │
 │ ew/api/contract.py  (column allowlist) │            │ server/   dashboard + /api/v1 query API   │
 │ make api-publish ───────────┐          │            │ queries/  one .sql file = one endpoint    │
 └─────────────────────────────┼──────────┘            │ web/      the dashboard (Leaflet, cosmos) │
                               ▼                       └──────────────────────────────────────────┘
          HF private dataset Nonsense727/hack-the-system-data  ──  api/v1/*.parquet, *.json
                               │
                               └── repository_dispatch "contract-updated" ──► .github/workflows/sync-contract.yml
                                                                                (downloads, tests, commits data/v1)
```

* **Data** flows one way: backend → Hugging Face → this repo. This repo never touches raw data.
* **The contract** (`contract/schema.json`) lists every dataset and column you can get. The backend
  owns it; the sync workflow copies each new bundle and contract here, runs the tests and commits them to
  `main` if they pass (or to branch `data-sync` and a red run if they don't).
* **Privacy** is enforced in the backend: only allowlisted columns leave it, text is scrubbed and the
  bundle is refused if a personal pattern remains. Don't add person-level data here either.

## Shaping the data you get

You never need a backend change to reshape responses. Three levels, from quickest to most flexible:

**1. Query parameters on any dataset** — `GET /api/v1/datasets/<name>`

```
/api/v1/datasets/signals?select=au2,period,zscore,sentence&zscore=gte.3&period=like.2024*&order=-zscore&limit=20
/api/v1/datasets/flags?select=parcel_id,signal_id,lon,lat&au2=01113&geometry=is.notnull&format=csv
/api/v1/datasets/places?au2=in.01101,01102
```

| param | meaning |
|---|---|
| `select=a,b` | columns to return (default: all) |
| `<column>=<op>.<value>` | filter; ops `eq neq gt gte lt lte like in is` (`like` uses `*` or `%`; `is.null`, `is.notnull`); plain `col=value` means `eq` |
| `order=-col,col2` | sort; `-` = descending |
| `limit`, `offset` | paging (limit ≤ 10 000, default 100) |
| `format=csv` | CSV instead of JSON; `count=false` skips the total |

**2. SQL query files** — every `queries/<name>.sql` is served at `GET /api/v1/queries/<name>`.

```sql
-- Soums/districts ranked by risk for one period, with names and the explanation headline.
-- @param period VARCHAR = 2024
-- @param limit INTEGER = 20
SELECT r.au2, r.au2_name, round(r.risk, 2) AS risk, e.headline
FROM risk r LEFT JOIN explanations e USING (au2, period)
WHERE r.period = $period
ORDER BY r.risk DESC
LIMIT $limit
```

Dataset names are SQL views (DuckDB dialect). Declare each parameter with `-- @param name TYPE [= default]`
(no default = required); values are always bound, never pasted into SQL. The tests compile every
query against the contract, so a query that uses a missing column fails CI instead of the demo.

**3. Your own response shapes** — the dashboard's endpoints live in `server/dashboard.py`; change them or
add routes in `server/app.py`. If you build a separate frontend (React/Vite/Next...), point it at
`http://127.0.0.1:8765/api/...`: CORS is open for `localhost` origins.

**Need a column that is not in the contract?** Open a *Data request* issue in the backend repo. The backend
adds it to `ew/api/contract.py` after a privacy check and republishes; it arrives here automatically.

## API reference

The live reference with every column is at **`/api/v1/docs`** (generated from the contract).

| endpoint | returns |
|---|---|
| `/api/v1/meta` | bundle manifest: version, generated_at, backend commit, row counts, checksums |
| `/api/v1/datasets` | the contract (datasets, columns, types, descriptions) |
| `/api/v1/datasets/<name>` | rows of a dataset (see parameters above) |
| `/api/v1/queries`, `/api/v1/queries/<name>` | list / run SQL query files |
| `/api/v1/files/<name>` | `boundaries.geojson`, `graph.json`, `texts.json`, `alignment.json` |
| `/api/catalog`, `/api/period`, `/api/detail`, `/api/flags`, `/api/cells`, `/api/checks`, `/api/alerts`, `/api/graph`, `/api/boundaries` | shapes used by the bundled dashboard |

Datasets in v1: `places`, `risk`, `explanations`, `stability`, `alerts`, `alerts_live`, `checks`, `signals`,
`flags`, `cells`. Codes: `au2` is the 5-digit soum/district code (join key), periods are `YYYY` or `YYYY-MM`.
A risk score means "unusual compared with history and peers", never proof of wrongdoing; the UI must keep
the caveats.

## Working in this repo: push, CI, auto-merge

```bash
git switch -c my-change          # work on any branch, never directly on main
# ...edit...
make check                       # same checks CI runs
git push -u origin my-change
```

On every push CI merges `main` into your branch (locally), runs the tests and the JS syntax check, and
**if green opens a pull request and merges it automatically** — no approval needed. If it is red, read the
Actions log, fix, push again. Keep pushing to the same branch as long as you like; each green push merges.

## Access

* **GitHub:** write access to this repo (and read access to the backend for data requests). That's all.
* **Hugging Face:** not needed on your machine. The read token lives only in this repo's Actions secret
  `HF_TOKEN`, used by the sync workflow. `make pull` can use a token from `.env` if you ever want to
  download straight from HF, but normal work never needs it. Never commit a token.
* There is **no database server**: the bundle is Parquet files queried in-process with DuckDB, so there is no
  database password to manage.

## Layout

```
contract/schema.json   data contract, synced from the backend (don't edit by hand)
data/v1/               the data bundle, synced from the backend by CI (don't edit by hand)
server/                HTTP server: app.py (routes), dashboard.py, query.py, docs.py, data.py, i18n.py
queries/               SQL endpoints
web/                   dashboard: index.html, *.js, *.css, i18n/mn.json (UI text), vendor/
scripts/               pull_data.py (HF download, used by CI)
tests/                 fixture.py (synthetic bundle), API and contract tests
```
