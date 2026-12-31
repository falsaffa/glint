.PHONY: install dev sign-in-link stop generate analysis-accuracy answers migration spec release-note release test test-backend test-website test-bigquery e2e e2e-ui e2e-report e2e-repeat e2e-speed e2e-build e2e-server e2e-website e2e-run e2e-browser test-databases screenshots screenshots-run screenshots-update screenshots-report check check-all check-repo scan lint lint-repo lint-backend lint-website lint-e2e image

install: ## Install dependencies
	npm --prefix website ci
	cd backend && go mod download
	npm --prefix e2e ci
	cd e2e && npx playwright install chromium

# Chromium, and what it needs on a new Linux computer, such as GitHub's.
e2e-browser:
	cd e2e && npx playwright install --with-deps chromium

dev: ## Run Glint at http://localhost:1228
	./scripts/with-dev-env.sh ./scripts/dev.sh

sign-in-link: ## Print a link that lets a local Admin add a passkey: make sign-in-link email=ada@example.com
	@test -n "$(email)" || { echo "usage: make sign-in-link email=<an Admin's email>" >&2; exit 1; }
	cd backend && go build -o bin/glint ./cmd/glint
	./scripts/with-dev-env.sh backend/bin/glint sign-in-link "$(email)"

stop: ## Stop the Docker services, keeping the development data
	docker compose --profile dev --profile test down

generate: ## Regenerate code and MCP tools from proto/, the JSON Schema for chart configs, and the compiled chart analysis
	./scripts/build-analysis.sh
	website/node_modules/.bin/buf lint proto
	website/node_modules/.bin/buf generate proto --template proto/buf.gen.yaml
	website/node_modules/.bin/buf build proto --exclude-imports -o backend/internal/mcpserver/api.binpb
	cd website && npx vitest run src/charts/schema.test.ts src/charts/analyze/analyze.test.ts --update
	cp schemas/chart-config.v1.json backend/internal/mcpserver/chart-config.v1.json

analysis-accuracy: ## Measure how often Analyze's range holds the next value, on made-up charts
	./scripts/build-analysis.sh measure

answers: e2e-build ## Measure how much context helps Claude answer right, in 100 conversations, which cost money or count towards a plan
	cd e2e && npx playwright test --config answers/playwright.config.ts

migration: ## Add a migration named by the time, as in `make migration name=add_widgets`
	./scripts/new-migration.sh "$(name)"

spec: ## Add a spec named by the time, as in `make spec name=saved-views`
	./scripts/new-spec.sh "$(name)"

release-note: ## Add a note for the next release, as in `make release-note name=saved-views`
	./scripts/new-release-note.sh "$(name)"

release: ## Combine the pending release notes into a version, as in `make release version=0.1.0`
	./scripts/release.sh "$(version)"

test: test-backend test-website ## Run all tests

test-backend: test-databases ## Run the Go tests, with throwaway Postgres, ClickHouse, and MongoDB servers. shard=1/3 runs a third of them
	packages="$$(./scripts/go-packages.sh $(shard))" && cd backend && go test -race $$packages

test-databases:
	docker compose --profile test up --detach --wait postgres-test source-oldest images-test clickhouse-24-8 clickhouse-26-8 mongodb-5-0 mongodb-9-0

test-website: ## Run the website's tests
	npm --prefix website test

test-bigquery: ## Test against the real BigQuery, with a service account key in GLINT_TEST_BIGQUERY_KEY
	@# The tests keep a dataset named glint_tests in the key's project, and change nothing else.
	@test -n "$$GLINT_TEST_BIGQUERY_KEY" || { echo "Set GLINT_TEST_BIGQUERY_KEY to the JSON key of a service account in a Google Cloud project for tests." >&2; exit 1; }
	cd backend && go test -count=1 -run Live ./internal/source/bigquery ./internal/connections

e2e: e2e-build ## Test Glint in a real browser, as a person would use it
	$(MAKE) e2e-run
	./scripts/check-e2e-changes.sh

# With what's already built. only="--project speed --no-deps" runs some of them.
e2e-run:
	cd e2e && npx playwright test $(only)

e2e-ui: e2e-build ## Open a window to run the browser tests one by one, and watch each step
	cd e2e && npx playwright test --ui

e2e-report: ## Open the report from the last `make e2e`, with a screenshot of each test
	cd e2e && npx playwright show-report report

e2e-repeat: e2e-build ## Run each browser test 10 times, to find any that only pass sometimes
	@# One at a time, since Playwright doesn't repeat a project that another waits for.
	cd e2e && npx playwright test --project browser --project images --repeat-each 10 --reporter dot
	cd e2e && npx playwright test --project speed --no-deps --repeat-each 10 --reporter dot

e2e-speed: e2e-build ## Time moving and resizing charts on the busiest dashboard
	cd e2e && npx playwright test --project speed --no-deps

e2e-build:
	$(MAKE) -j3 e2e-server e2e-website test-databases

e2e-server:
	cd backend && go build -o bin/glint-e2e ./cmd/glint
	cd backend && go build -o bin/bigquery-e2e ./internal/source/bigquery/bigquerytest/serve

e2e-website:
	npm --prefix website run build -- --logLevel error

screenshots: e2e-website ## Check that charts look the same as in their screenshots
	$(MAKE) screenshots-run

# With the website that's already built.
screenshots-run:
	./scripts/screenshots.sh

screenshots-update: e2e-website ## Replace the screenshots of charts that were meant to change
	./scripts/screenshots.sh update

screenshots-report: ## Open the report from the last `make screenshots`, with before, after, and the difference
	cd e2e && npx playwright show-report visual/report

check: ## Run the checks that this branch's changes need, before it's done
	@./scripts/check.sh

check-all: ## Run every check, whatever this branch changes
	@./scripts/check.sh all

# What every branch needs, whatever it changes.
check-repo: lint-repo
	./scripts/check-release-notes.sh branch
	./scripts/check-e2e-changes.sh

scan: ## Look for vulnerable dependencies and committed secrets, before a release
	./scripts/scan.sh

lint: lint-repo lint-backend lint-website lint-e2e ## Check formatting, types, and common mistakes

lint-repo:
	./scripts/check-spec-names.sh
	./scripts/check-release-notes.sh
	./scripts/build-analysis.sh check

lint-backend:
	cd backend && test -z "$$(gofmt -l .)" && go vet ./... && go tool staticcheck ./...

lint-website:
	npm --prefix website run lint
	cd website && npx tsc --noEmit

lint-e2e:
	cd e2e && npx tsc

image: ## Build the Docker image
	docker build -t glint .
