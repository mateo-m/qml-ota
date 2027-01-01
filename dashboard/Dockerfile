# The build needs the whole repository: docker build -f dashboard/Dockerfile .
# Its result is the same for each processor, so only the last image is for the one that runs it.
FROM --platform=$BUILDPLATFORM oven/bun:1.5.0-alpine AS build
WORKDIR /build
COPY package.json bun.lock ./
COPY vendor ./vendor
RUN bun install --production --frozen-lockfile --ignore-scripts
WORKDIR /build/dashboard
COPY dashboard/package.json dashboard/bun.lock ./
RUN bun install --frozen-lockfile
COPY qml ../qml
COPY src ../src
COPY dashboard ./
RUN bun run build && bun build server/main.ts --target=bun --outfile=main.js && mkdir /data

FROM oven/bun:1.5.0-alpine
LABEL org.opencontainers.image.source=https://github.com/mateo-m/qml-ota
LABEL org.opencontainers.image.licenses=MIT
WORKDIR /app
COPY --from=build /build/dashboard/main.js ./server/main.js
COPY --from=build /build/dashboard/dist ./dist
COPY --from=build --chown=bun:bun /data /data
COPY dashboard/migrations ./migrations
ENV NODE_ENV=production DATA=/data
USER bun
VOLUME /data
EXPOSE 3000
CMD ["bun", "server/main.js"]
