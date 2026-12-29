# Bugsink's own image plus Debian security fixes that its newest release does not
# include yet. Only the packages named below are upgraded. Remove a package once
# the pinned image ships the fixed version itself.
FROM bugsink/bugsink:2@sha256:307214ecfaa99ce0af721d4014e7b80bffb6f6a794f99d89e125f388b67b7416

USER root
# libzstd1: CVE-2026-124851. login.defs and passwd: CVE-2026-135901.
# libc: CVE-2026-136270. OpenSSL: CVE-2026-107494 and CVE-2026-124709.
# libmariadb3 and mariadb-common: CVE-2026-101679, CVE-2026-101775 and CVE-2026-101796.
RUN apt-get update \
    && apt-get install -y --no-install-recommends --only-upgrade libzstd1 login.defs passwd libc-bin libc6 \
        libssl3t64 openssl openssl-provider-legacy libmariadb3 mariadb-common \
    && rm -rf /var/lib/apt/lists/*
USER bugsink
