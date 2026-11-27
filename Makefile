PY ?= .venv/bin/python
PORT ?= 8765

.PHONY: setup pull dev demo fixture test check

setup:            ## create .venv, install dependencies, create .env from the example
	python3 -m venv .venv
	$(PY) -m pip install -q -r requirements.txt
	@test -f .env || (cp .env.example .env && echo "created .env — paste your HF token into it")

pull:             ## download the real data bundle from Hugging Face into data/v1 (needs HF_TOKEN)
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
