FROM rust:1.95-bookworm AS builder
WORKDIR /build
COPY Cargo.toml Cargo.lock ./
COPY src ./src
RUN cargo build --release --locked

FROM debian:bookworm-slim
WORKDIR /app
COPY --from=builder /build/target/release/link-trace-analytics /usr/local/bin/
COPY migrations ./migrations
ENV LISTEN_ADDR=0.0.0.0:8788
EXPOSE 8788
USER 65534:65534
ENTRYPOINT ["link-trace-analytics"]
