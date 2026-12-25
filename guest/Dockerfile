FROM node:24.12.0-bookworm-slim
WORKDIR /opt/forkproof
COPY ledger.mjs send.mjs server.mjs ./
RUN mkdir -p /data
CMD ["node","/opt/forkproof/server.mjs"]
