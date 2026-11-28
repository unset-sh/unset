# Official Debian trixie-20261104-slim ARM64 base, published 2026-11-05.
FROM debian@sha256:24a01011d10eba3a023bc8585b9650b8b29021240d4217c05b905e09ef4a5232

# Build context contains only the integrity-verified official Microsoft 0.3.1
# Linux ARM64 executable and its published license, never credentials or code.
COPY postgres-mcp /usr/local/bin/postgres-mcp
COPY LICENSE /usr/share/doc/postgres-mcp/LICENSE
RUN echo '60733985cb4ad58ffef1c87bd2402e4bdcb7455c06959c918970cdaadfe87936  /usr/local/bin/postgres-mcp' | sha256sum --check \
    && useradd --uid 10001 --create-home --shell /usr/sbin/nologin mcp \
    && mkdir -p /home/mcp/.postgres-mcp \
    && chown -R mcp:mcp /home/mcp

USER mcp
ENV HOME=/home/mcp
WORKDIR /home/mcp
ENTRYPOINT ["/usr/local/bin/postgres-mcp"]
CMD ["run", "--no-telemetry"]
