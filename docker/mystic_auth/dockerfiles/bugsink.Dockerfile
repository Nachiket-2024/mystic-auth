# Bugsink's own image plus Debian security fixes that its newest release does not
# include yet. Only the packages named below are upgraded. Remove a package once
# the pinned image ships the fixed version itself.
FROM bugsink/bugsink:2@sha256:661e8796ae4f6e505d22ca8205bc7ad77214a5e9a18c820299e0f1aa4dc6b1ad

USER root
# libzstd1: CVE-2026-124851. login.defs and passwd: CVE-2026-135901.
# libc: CVE-2026-136270. OpenSSL: CVE-2026-107494 and CVE-2026-124709.
RUN apt-get update \
    && apt-get install -y --no-install-recommends --only-upgrade libzstd1 login.defs passwd libc-bin libc6 \
        libssl3t64 openssl openssl-provider-legacy \
    && rm -rf /var/lib/apt/lists/*
USER bugsink
