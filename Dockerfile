# 1️⃣ Frontend Build stage
FROM node:24-slim AS frontend

ENV BACKEND_URL=""
ENV NODE_ENV=production

WORKDIR /app

COPY ./sdk ./sdk
RUN cd sdk && \
    yarn install --production=false && \
    yarn build && \
    cd ..

COPY ./frontend ./frontend
COPY ./electron/src/shared/desktopProtocol.ts ./electron/src/shared/desktopProtocol.ts
# the frontend's postbuild lists its third-party licences with this
COPY ./scripts/third-party-notices.mjs ./scripts/third-party-notices.mjs

# What the settings show as this build (frontend/vite.config.js): the release tag,
# branch and short commit. There's no git here, so they're passed in
# (.github/workflows/ci.yml); without them it shows 1.0.0 and no branch or commit.
ARG REFRACT_VERSION=""
ARG REFRACT_GIT_BRANCH=""
ARG REFRACT_GIT_COMMIT=""

# install all dependencies (including devDependencies needed for webpack build)
RUN cd frontend && \
    yarn install --production=false && \
    yarn build

# ffmpeg build stage. Debian's ffmpeg package ships ~130 MB of codecs and formats this app never uses, so
# this builds only the profile-video and mobile attachment playback paths.
#
# To add a codec or format, add its name to the matching list below and rebuild, e.g.
#   docker compose build --build-arg FFMPEG_DECODERS=vp8,vp9,libvpx_vp8,libvpx_vp9,h264 backend
# Lists are comma-separated and use ffmpeg's own names (`./configure --list-decoders` and so on).
# A codec that needs an outside library (such as libopus) also needs that library's -dev package in
# the RUN below, its runtime package in the backend stage, and its `--enable-lib...` flag.
FROM node:24-slim AS ffmpeg

ARG FFMPEG_VERSION=8.1.3

# Profile WebM plus H.264/AAC MP4 copies for native iOS playback.
ARG FFMPEG_PROTOCOLS=file
ARG FFMPEG_DEMUXERS=matroska,mov
# image2 writes the poster frame, png is its encoder
ARG FFMPEG_MUXERS=webm,image2,mp4
ARG FFMPEG_PARSERS=vp8,vp9,av1,h264,aac,opus,vorbis
# the webm muxer inserts vp9_superframe when it writes VP9
ARG FFMPEG_BSFS=vp9_superframe
ARG FFMPEG_DECODERS=vp8,vp9,libvpx_vp8,libvpx_vp9,libdav1d,opus,vorbis
ARG FFMPEG_ENCODERS=libvpx_vp9,png,libx264,aac
ARG FFMPEG_FILTERS=crop,scale,pad,fps,format,aresample,aformat

# The -dev packages match the runtime libraries the backend stage installs (same Debian release).
# --enable-libvpx stays on because the VP9 encoder needs it.
COPY ./docker/fixtures/playback.webm /tmp/playback.webm
RUN apt-get update && \
    apt-get install -y --no-install-recommends build-essential nasm pkg-config curl ca-certificates xz-utils \
      libvpx-dev libx264-dev libdav1d-dev zlib1g-dev && \
    curl -fsSL https://ffmpeg.org/releases/ffmpeg-${FFMPEG_VERSION}.tar.xz -o /tmp/ffmpeg.tar.xz && \
    tar -xJf /tmp/ffmpeg.tar.xz -C /tmp && \
    cd /tmp/ffmpeg-${FFMPEG_VERSION} && \
    ./configure \
      --prefix=/usr/local \
      --disable-shared --enable-static \
      --disable-autodetect --disable-doc --disable-debug --disable-network \
      --disable-everything \
      --disable-programs --enable-ffmpeg --enable-ffprobe \
      --enable-protocol=${FFMPEG_PROTOCOLS} \
      --enable-demuxer=${FFMPEG_DEMUXERS} \
      --enable-muxer=${FFMPEG_MUXERS} \
      --enable-parser=${FFMPEG_PARSERS} \
      --enable-bsf=${FFMPEG_BSFS} \
      --enable-decoder=${FFMPEG_DECODERS} \
      --enable-encoder=${FFMPEG_ENCODERS} \
      --enable-filter=${FFMPEG_FILTERS} \
      --enable-libvpx \
      --enable-gpl --enable-libx264 --enable-libdav1d \
      --enable-zlib && \
    make -j"$(nproc)" && \
    make install && \
    mkdir -p /usr/local/share/licenses/ffmpeg && \
    cp COPYING.GPLv2 /usr/local/share/licenses/ffmpeg/ && \
    ./ffmpeg -hide_banner -buildconf > /usr/local/share/licenses/ffmpeg/BUILD && \
    printf 'FFmpeg %s\nSource: https://ffmpeg.org/releases/ffmpeg-%s.tar.xz\n' "${FFMPEG_VERSION}" "${FFMPEG_VERSION}" \
      >> /usr/local/share/licenses/ffmpeg/BUILD && \
    dpkg-query -W libx264-164 libdav1d6 libvpx7 >> /usr/local/share/licenses/ffmpeg/BUILD && \
    ./ffmpeg -hide_banner -nostdin -loglevel error -protocol_whitelist file -f matroska -i /tmp/playback.webm \
      -map 0:v:0 -map 0:a:0 -vf "scale=32:32:force_divisible_by=2,pad=64:32:16:0:color=black,fps=30" \
      -c:v libx264 -pix_fmt yuv420p -c:a aac -ac 2 -movflags +faststart -f mp4 /tmp/playback.mp4 && \
    ./ffprobe -v error -show_entries stream=codec_name -of csv=p=0 /tmp/playback.mp4 > /tmp/playback-codecs && \
    grep -qx h264 /tmp/playback-codecs && grep -qx aac /tmp/playback-codecs && \
    ./ffprobe -v error -select_streams v:0 -show_entries stream=width,height -of csv=s=x:p=0 \
      /tmp/playback.mp4 > /tmp/playback-dimensions && \
    grep -qx 64x32 /tmp/playback-dimensions && \
    rm -f /tmp/playback.webm /tmp/playback.mp4 /tmp/playback-codecs /tmp/playback-dimensions && \
    rm -rf /tmp/ffmpeg*

# 2️⃣ Backend stage. Debian (glibc) rather than Alpine: musl's resolver drops lookups through Docker's
# embedded DNS, which glibc's doesn't.
FROM node:24-slim

# ffmpeg re-encodes profile WebM and makes iOS-compatible attachment copies.
# Keep runtime libraries aligned with the codec build above. curl is for the compose healthcheck.
RUN apt-get update && \
    apt-get install -y --no-install-recommends libvpx7 libx264-164 libdav1d6 zlib1g curl && \
    rm -rf /var/lib/apt/lists/*

COPY --from=ffmpeg /usr/local/bin/ffmpeg /usr/local/bin/ffprobe /usr/local/bin/

# libx264 makes this FFmpeg build GPL: ship its licence and reproducible build details.
COPY --from=ffmpeg /usr/local/share/licenses/ffmpeg/ /usr/local/share/licenses/ffmpeg/

# the server runs through the backend's own tsx (see ecosystem.config.cjs), so only pm2 is global
RUN npm install pm2 -g && npm cache clean --force

WORKDIR /app

COPY ./sdk ./sdk
# Once built, the SDK's devDependencies are dropped: the backend install copies ../sdk, so anything left
# in sdk/node_modules would ship twice. The backend installs the SDK's runtime dependencies itself.
RUN cd sdk && \
    yarn install --production=false && \
    yarn build && \
    rm -rf node_modules && \
    yarn cache clean && \
    cd ..

# Only the manifests before the install, so a source edit doesn't rerun it. The rest of the backend is copied after.
COPY ./backend/package.json ./backend/yarn.lock ./backend/

# Runtime dependencies only: the server runs from source through tsx, so devDependencies (TypeScript,
# mocha, prettier, sqlite3, test fixtures) are not needed here
# sharp's musl binaries are dead weight on glibc
RUN cd backend/ && \
    yarn install --production && \
    rm -rf node_modules/@img/sharp-libvips-linuxmusl-* node_modules/@img/sharp-linuxmusl-* && \
    yarn cache clean

# source and built frontend last, so code edits reuse every layer above
COPY ./backend ./backend

# copy built frontend from the previous stage
COPY --from=frontend /app/frontend/dist/ ./backend/dist/

# the licences of the third-party code in this image (the web app's are in its licenses/ folder)
COPY ./docker/NOTICE ./NOTICE
COPY ./docker/licenses.extra.json ./scripts/third-party-notices.mjs /tmp/notices/
RUN node /tmp/notices/third-party-notices.mjs backend THIRD_PARTY_NOTICES.json --extra /tmp/notices/licenses.extra.json && \
    rm -rf /tmp/notices

# Writable by the node user: the data volume, the /data mount compose uses, and the
# server's .data (logs). Everything else stays root-owned and read-only.
RUN mkdir -p /app/data /data /app/backend/.data/logs && \
    chown -R node:node /app/data /data /app/backend/.data

# Unprivileged from here on. pm2 and its logrotate module are installed as this user, so they land in the
# home directory the server runs from.
USER node

# logrotate: retain the 7 most recent rotated logs
RUN pm2 install pm2-logrotate && \
    pm2 set pm2-logrotate:retain 7 && \
    npm cache clean --force

# Expose API port

EXPOSE 3000

# mount paths
VOLUME ["/app/data"]

# Uploads and the keys the server creates on first start belong on the data volume, whatever
# runs the image; docker/docker-compose.yaml points this at its own /data mount.
ENV DATA_DIR=/app/data
# ecosystem.config.cjs always runs federation's inbox and outbox workers, keeping slow peers off the API server
ENV FEDERATION_QUEUE_WORKERS=separate

WORKDIR /app/backend

# Start API backend
CMD [ "sh", "./scripts/server-wrapper.sh" ]
