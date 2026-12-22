.PHONY: setup dev api web build serve native test autostart autostart-off

setup:            ## install backend + frontend dependencies
	python3 -m venv .venv
	cd backend && ../.venv/bin/pip install -r requirements-dev.txt
	cd frontend && npm install

api:              ## run the API with auto-reload on :8765
	cd backend && ../.venv/bin/uvicorn app.main:app --port 8765 --timeout-graceful-shutdown 3 --reload --reload-dir app

web:              ## run the Vite dev server on :5173 (proxies /api to :8765)
	cd frontend && npm run dev

dev:              ## run API + frontend together
	$(MAKE) -j2 api web

build:            ## build the frontend into frontend/dist
	cd frontend && npx tsc -b && npx vite build

serve: build      ## production-style: one process serves API + built SPA on :8765
	cd backend && ../.venv/bin/uvicorn app.main:app --port 8765 --timeout-graceful-shutdown 3

native:           ## rebuild the C++ kernel after editing backend/native/src
	cd backend && ../.venv/bin/pip install --force-reinstall --no-deps ./native

test:
	cd backend && ../.venv/bin/python -m pytest -q

autostart: build  ## macOS: keep the app running and push the ledger hourly
	./scripts/autostart.sh on

autostart-off:    ## macOS: undo autostart
	./scripts/autostart.sh off
