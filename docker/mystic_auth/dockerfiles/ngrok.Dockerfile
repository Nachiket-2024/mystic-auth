# Minimal ngrok agent image. The vendor's ngrok/ngrok images carry a large OS
# package set the agent never uses (trivy: 340 vulnerabilities in the debian
# image, 91 in alpine). The static ngrok binary on a bare `scratch` base shows
# only the vulnerabilities in ngrok's own Go dependencies, at about a tenth of
# the size.
#
# The binary is statically linked, so it needs only a CA bundle for outbound TLS
# to ngrok's edge. No vendor entrypoint is needed: --authtoken is a CLI flag, so
# the compose service's `command:` passes the authtoken explicitly instead of
# relying on the vendor image's env-var-to-config-file rewrite.
FROM ngrok/ngrok@sha256:4df1fd68f6dfbcea2e43febba850269c308ae5cae6bc4f64486d17e818e39bb9 AS source

FROM golang:1.27.5-alpine@sha256:8a75a689dd0c842764e6df05ff6d8a06fd2c2824f3668352f747bef28e6b39fa AS healthcheck-build
WORKDIR /src
COPY docker/mystic_auth/ngrok/ngrok-healthcheck.go ./healthcheck.go
COPY docker/mystic_auth/ngrok/ngrok-healthcheck_test.go ./healthcheck_test.go
RUN GO111MODULE=off go test -v ./healthcheck.go ./healthcheck_test.go
RUN GO111MODULE=off CGO_ENABLED=0 go build -trimpath -ldflags='-s -w' -o /healthcheck ./healthcheck.go
COPY docker/mystic_auth/ngrok/ngrok-supervisor.go ./supervisor.go
COPY docker/mystic_auth/ngrok/ngrok-supervisor_test.go ./supervisor_test.go
RUN GO111MODULE=off go test -v ./supervisor.go ./supervisor_test.go
RUN GO111MODULE=off CGO_ENABLED=0 go build -trimpath -ldflags='-s -w' -o /supervisor ./supervisor.go

FROM scratch
COPY --from=source /bin/ngrok /ngrok
COPY --from=source /etc/ssl/certs/ca-bundle.crt /etc/ssl/certs/ca-certificates.crt
COPY --from=healthcheck-build /healthcheck /healthcheck
COPY --from=healthcheck-build /supervisor /supervisor
USER 65532:65532
HEALTHCHECK --interval=15s --timeout=10s --start-period=20s --retries=3 CMD ["/healthcheck"]
ENTRYPOINT ["/supervisor"]
