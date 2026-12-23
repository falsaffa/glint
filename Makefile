.PHONY: install secrets dev stop generate migration spec test lint image

install: ## Install dependencies
	npm --prefix website ci
	cd backend && go mod download

secrets: ## Create the local secrets in 1Password, and register Glint with PocketID
	./scripts/setup-secrets.sh

dev: ## Run Glint at http://localhost:1228
	op run --env-file=dev.env -- ./scripts/dev.sh

stop: ## Stop the Docker services, keeping the development data
	docker compose --profile dev --profile test down

generate: ## Regenerate code and MCP tools from proto/, and the JSON Schema for chart configs
	website/node_modules/.bin/buf lint proto
	website/node_modules/.bin/buf generate proto --template proto/buf.gen.yaml
	website/node_modules/.bin/buf build proto --exclude-imports -o backend/internal/mcpserver/api.binpb
	cd website && npx vitest run src/charts/schema.test.ts --update
	cp schemas/chart-config.v1.json backend/internal/mcpserver/chart-config.v1.json

migration: ## Add a migration named by the time, as in `make migration name=add_widgets`
	./scripts/new-migration.sh "$(name)"

spec: ## Add a spec named by the time, as in `make spec name=saved-views`
	./scripts/new-spec.sh "$(name)"

test: ## Run all tests
	docker compose --profile test up --detach --wait postgres-test source-test
	cd backend && go test -race ./...
	npm --prefix website test

lint: ## Check formatting, types, and common mistakes
	./scripts/check-spec-names.sh
	cd backend && test -z "$$(gofmt -l .)" && go vet ./... && go tool staticcheck ./...
	npm --prefix website run lint
	cd website && npx tsc --noEmit

image: ## Build the Docker image
	docker build -t glint .
