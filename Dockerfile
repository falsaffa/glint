FROM node:26-alpine AS website
WORKDIR /src
COPY website/package.json website/package-lock.json ./
RUN npm ci --ignore-scripts
COPY website/ ./
RUN npm run build

FROM golang:1.27.5-alpine AS backend
WORKDIR /src
COPY backend/go.mod backend/go.sum ./
RUN go mod download
COPY backend/ ./
# Compiling the BigQuery SQL parser takes over 6 GB of memory by default. This
# lowers it to under 5, and changes only how long it takes.
RUN GOGC=25 CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /glint ./cmd/glint

FROM gcr.io/distroless/static-debian12:nonroot
COPY --from=backend /glint /glint
COPY --from=website /src/dist /web
ENV GLINT_HOST=0.0.0.0 GLINT_WEB_DIR=/web
# The website, the API, and MCP. 1229 has only the API, and 1230 only MCP, for
# those who publish them.
EXPOSE 1228
ENTRYPOINT ["/glint"]
