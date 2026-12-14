# Build MaxMind's geoipupdate from its published source release so the Go
# standard library and Alpine packages get security fixes before MaxMind
# republishes its image. Keep the source archive digest-pinned and retain
# dependency notices in the resulting runtime image. The entry script is
# upstream's own, so GEOIPUPDATE_* variables and the update loop behave the same.
FROM golang:1.27.5-alpine@sha256:116c17d8c68fa18fe4d06e6701246279c4640780f2b45d91282fa33b3bc8e3b1 AS builder

ARG GEOIPUPDATE_VERSION=8.0.0
ARG GEOIPUPDATE_SOURCE_SHA256=5c08b39d2ac49ad492138b3d618dddac130065852b6237ec450bac856ace7e0a

RUN apk add --no-cache ca-certificates curl tar \
    && mkdir /src /out \
    && curl -fsSL "https://github.com/maxmind/geoipupdate/archive/refs/tags/v${GEOIPUPDATE_VERSION}.tar.gz" -o /tmp/geoipupdate.tar.gz \
    && echo "${GEOIPUPDATE_SOURCE_SHA256}  /tmp/geoipupdate.tar.gz" | sha256sum -c - \
    && tar -xzf /tmp/geoipupdate.tar.gz --strip-components=1 -C /src \
    && rm -f /tmp/geoipupdate.tar.gz

WORKDIR /src

RUN go install github.com/google/go-licenses@v1.6.0

RUN go test ./... \
    && /go/bin/go-licenses save ./cmd/geoipupdate --save_path=/out/licenses \
    && cp LICENSE-APACHE LICENSE-MIT /out/licenses/ \
    && CGO_ENABLED=0 go build -mod=readonly -trimpath -ldflags="-s -w -X main.version=${GEOIPUPDATE_VERSION}" -o /out/geoipupdate ./cmd/geoipupdate

FROM alpine:3.25@sha256:69447917796609cfd4bc55d0e4989e311549510ca3c5ee4eb768e25dce5f78bc
# Pull in Alpine security patches released since the base image was built.
RUN apk upgrade --no-cache
COPY --from=builder /src/docker/entry.sh /usr/bin/entry.sh
COPY --from=builder /out/geoipupdate /usr/bin/geoipupdate
COPY --from=builder /out/licenses/ /usr/share/licenses/geoipupdate/
COPY docker/mystic_auth/dockerfiles/geoipupdate-entrypoint.sh /usr/bin/geoipupdate-entrypoint.sh
RUN chmod 0755 /usr/bin/entry.sh /usr/bin/geoipupdate /usr/bin/geoipupdate-entrypoint.sh
# entry.sh only ever writes to GEOIPUPDATE_DATABASE_DIRECTORY (the geoip_data
# volume) and /tmp (already a world-writable tmpfs mount in every compose
# mode), so it needs no root privilege. Own the mountpoint ahead of time: an
# empty named volume inherits the ownership this directory has in the image.
# Fixed IDs: the geoipupdate-init service in each compose file uses them.
# Alpine's busybox upgrade adds an unused klogd account that takes both.
RUN if getent passwd klogd >/dev/null; then deluser klogd; fi \
    && addgroup -S -g 101 geoipupdate && adduser -S -u 100 -G geoipupdate geoipupdate \
    && mkdir -p /usr/share/GeoIP /var/lib/geoipupdate \
    && chown -R geoipupdate:geoipupdate /usr/share/GeoIP /var/lib/geoipupdate
WORKDIR /var/lib/geoipupdate
VOLUME ["/usr/share/GeoIP"]
USER geoipupdate
ENTRYPOINT ["/usr/bin/geoipupdate-entrypoint.sh"]
