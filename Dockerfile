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
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /glint ./cmd/glint

FROM gcr.io/distroless/static-debian12:nonroot
COPY --from=backend /glint /glint
COPY --from=website /src/dist /web
ENV GLINT_HOST=0.0.0.0 GLINT_WEB_DIR=/web
EXPOSE 1228 1229 1230
ENTRYPOINT ["/glint"]
