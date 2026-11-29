# Bugsink's own image plus Debian security fixes that its newest release does not
# include yet. Only the packages named below are upgraded. Remove a package once
# the pinned image ships the fixed version itself.
FROM bugsink/bugsink:2@sha256:542410db0bbc728a1243ce7c9669397bc64603882de7a97372bf8cf3ac4953ca

USER root
# libzstd1: CVE-2026-124851. login.defs and passwd: CVE-2026-135901.
RUN apt-get update \
    && apt-get install -y --no-install-recommends --only-upgrade libzstd1 login.defs passwd \
    && rm -rf /var/lib/apt/lists/*
USER bugsink
