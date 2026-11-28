PY ?= .venv/bin/python
PORT ?= 8765

.PHONY: start setup pull dev demo fixture test check static deploy-api

start:            ## one command after cloning: install (first time) and run on the real data
	@test -x $(PY) || $(MAKE) setup
	$(MAKE) dev

setup:            ## create .venv and install dependencies (no token or .env needed)
	python3 -m venv .venv
	$(PY) -m pip install -q -r requirements.txt

pull:             ## optional: refresh data/v1 straight from Hugging Face (needs HF_TOKEN); normally just git pull
	$(PY) scripts/pull_data.py

dev:              ## run the dashboard + API on real data: http://127.0.0.1:8765/
	$(PY) -m server --port $(PORT)

fixture:          ## build the synthetic bundle in data/fixture/v1
	$(PY) tests/fixture.py data/fixture/v1

demo: fixture     ## run on synthetic data (no token needed)
	EW_DATA_DIR=data/fixture/v1 $(PY) -m server --port $(PORT)

test:             ## run the test suite (synthetic data)
	$(PY) -m pytest -q

check: test       ## what CI runs
	$(PY) -m compileall -q server scripts tests
	@command -v node >/dev/null && for f in web/*.js; do node --check $$f || exit 1; done || echo "node not found: skipped JS syntax check"

static:           ## build the dashboard as static files in dist/ (what Vercel serves; /api/* is forwarded, see vercel.json)
	python3 scripts/build_static.py

deploy-api:       ## push server + data/v1 of this checkout to the Hugging Face Space (needs a write HF_TOKEN; git pull first)
	$(PY) scripts/deploy_hf_space.py
