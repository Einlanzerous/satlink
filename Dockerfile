# syntax=docker/dockerfile:1.7

# Base image: Bun's only release cycle is `1`, so `1.4-alpine` is pinned to cycle
# precision and passes ~/construct-server/scripts/check-base-images.sh. A floating
# `oven/bun:alpine` would change under a rebuild with nothing in the diff.

# --- deps -------------------------------------------------------------------
FROM oven/bun:1.4-alpine AS deps
WORKDIR /app

# Every workspace manifest is needed for `--frozen-lockfile` to resolve, even though
# only the server's dependencies are installed.
COPY package.json bun.lock ./
COPY shared/package.json ./shared/
COPY server/package.json ./server/
COPY client/package.json ./client/

RUN bun install --frozen-lockfile --production --filter @satlink/server

# --- client -----------------------------------------------------------------
# The server serves the built client from the same process (SATL-16 ruling 1), so the
# bundle is built here and only client/dist crosses into the runtime stage.
FROM oven/bun:1.4-alpine AS client
WORKDIR /app

COPY package.json bun.lock tsconfig.base.json ./
COPY shared/package.json ./shared/
COPY server/package.json ./server/
COPY client/package.json ./client/
RUN bun install --frozen-lockfile --filter @satlink/client --filter @satlink/shared

COPY shared ./shared
COPY client/index.html client/vite.config.ts client/tsconfig.json ./client/
COPY client/src ./client/src
# client/public holds the favicon, touch icon and Placard mark; vite copies it into dist.
# Leaving it out shipped index.html links to files the image did not have (SATL-86).
COPY client/public ./client/public
# `vite build` directly: the package's `build` script also typechecks, which CI's `check`
# and `client-build` jobs already do and which would need the dev-only tsconfig here.
RUN cd client && bunx vite build
# Every root-relative href/src in the built index.html must exist in dist, so a link to a file
# the image lacks fails the build instead of shipping (SATL-86).
RUN cd client/dist && for p in $(grep -oE '(href|src)="/[^"]+"' index.html | sed -E 's/^(href|src)="//; s/"$//'); do test -f ".$p" || { echo "index.html references $p but dist lacks it" >&2; exit 1; }; done

# --- runtime ----------------------------------------------------------------
FROM oven/bun:1.4-alpine AS runtime
WORKDIR /app

ENV NODE_ENV=production

COPY --from=deps /app/node_modules ./node_modules
COPY --from=deps /app/server/node_modules ./server/node_modules
COPY shared ./shared
COPY server/package.json ./server/package.json
COPY server/src ./server/src
COPY server/drizzle ./server/drizzle
# server/src/index.ts resolves ../../client/dist from itself, i.e. /app/client/dist.
COPY --from=client /app/client/dist ./client/dist

# Build identity (PRINCIPLES.md section 4). A release build passes both, a merge build
# only GIT_SHA, and a plain `docker build` neither. A declared-but-unpassed ARG expands to the
# EMPTY STRING and is linked in over any default, so there is deliberately no
# default here: the fallback lives in server/src/lib/build-identity.ts, which maps
# a blank VERSION (or `latest`, or a `v` prefix) to "dev" and a blank GIT_SHA to null. Pass VERSION
# only on a release build, and never default it to a release version: an image built
# outside the release workflow must not be able to claim it is a release.
#
# Last, after every COPY: ENV and LABEL are image config, and GIT_SHA changes on
# every build, so placing them higher would invalidate every layer beneath them.
ARG VERSION
ARG GIT_SHA
ENV VERSION=${VERSION} \
    GIT_SHA=${GIT_SHA}
# source and title are set so the base image's (bun's) are not inherited.
LABEL org.opencontainers.image.version=${VERSION} \
      org.opencontainers.image.source=https://github.com/Einlanzerous/satlink \
      org.opencontainers.image.title=satlink \
      org.opencontainers.image.revision=${GIT_SHA}

USER bun
EXPOSE 4015

# Checks the payload, not just a 200: an auth redirect or a catch-all serving HTML
# also answers 200. `status: "ok"` fails closed on the 503 body too, and `sha` must
# be a key (value null is legal), so a handler that dropped the identity fails.
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD ["bun", "-e", "const r = await fetch(`http://127.0.0.1:${process.env.PORT || 4015}/healthz`); const b = await r.json(); process.exit(r.ok && b.status === 'ok' && typeof b.version === 'string' && 'sha' in b ? 0 : 1)"]

# Migrations run inside the process before it listens (src/index.ts).
CMD ["bun", "server/src/index.ts"]
