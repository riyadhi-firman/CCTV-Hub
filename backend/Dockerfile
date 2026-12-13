FROM rust:1.89-slim-bookworm AS builder
WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends pkg-config libssl-dev curl unzip && rm -rf /var/lib/apt/lists/*

COPY Cargo.toml ./
RUN mkdir -p src && echo "fn main() {}" > src/main.rs && cargo build --release && rm -rf src

COPY src ./src
COPY migrations ./migrations
RUN touch src/main.rs && cargo build --release

FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates libssl3 curl wget && rm -rf /var/lib/apt/lists/*
RUN useradd --create-home --shell /bin/bash cctvhub

WORKDIR /app
COPY --from=builder /app/target/release/cctv-hub-backend /usr/local/bin/cctv-hub-backend

USER cctvhub
EXPOSE 8080
CMD ["cctv-hub-backend"]
