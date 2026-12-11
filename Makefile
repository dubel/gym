# Local testing: `make run` starts the Vite dev server in the background, `make stop` stops it.
PORT ?= 5179
PID  := .vite.pid
LOG  := .vite.log

.PHONY: run stop status build

node_modules: package.json package-lock.json
	npm ci
	@touch node_modules

run: node_modules
	@if [ -f $(PID) ] && kill -0 $$(cat $(PID)) 2>/dev/null; then \
		echo "already running: http://127.0.0.1:$(PORT)/"; \
	else \
		setsid node_modules/.bin/vite --host 127.0.0.1 --port $(PORT) --strictPort > $(LOG) 2>&1 & echo $$! > $(PID); \
		for i in $$(seq 50); do grep -q "ready in" $(LOG) && break; sleep 0.2; done; \
		grep -q "ready in" $(LOG) || { cat $(LOG); rm -f $(PID); exit 1; }; \
		echo "http://127.0.0.1:$(PORT)/  (log: $(LOG))"; \
	fi

stop:
	@if [ -f $(PID) ]; then kill -- -$$(cat $(PID)) 2>/dev/null || true; rm -f $(PID); echo stopped; \
	else echo "not running"; fi

status:
	@if [ -f $(PID) ] && kill -0 $$(cat $(PID)) 2>/dev/null; then echo "running: http://127.0.0.1:$(PORT)/"; \
	else echo "not running"; fi

build: node_modules
	node_modules/.bin/vite build
