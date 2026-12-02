# The chat homeserver: Synapse 1.165.0 from hash-pinned wheels with the room policy module (unset_chat_policy/), not
# upstream's image, which ships gosu, start.py and every extra's packages. Built from this folder:
#   docker build apps/chat-server-policy
# The venv is built on the official Python 3.13 image and runs on Debian's python3.13 in distroless python3-debian13,
# which has no pip, shell or package manager. Distroless documents this pairing: build on python:3.13-slim-trixie and
# link the venv to the distroless interpreter path (GoogleContainerTools/distroless python3/README.md).
# Both bases by index digest, read 2026-12-02. The python one is build-only.
FROM python:3.13-slim-trixie@sha256:168d3a5d10f2152f8e8d77b6843ac82c22a846cfefeef7afdf9aa630404e82a7 AS build
COPY requirements.txt /tmp/requirements.txt
# --require-hashes: every file is the one hashed there; --no-deps: pip resolves nothing; --only-binary: no package's
# build script runs. The venv's interpreter is /usr/bin/python3.13, where distroless has it.
RUN ln -s /usr/local/bin/python3.13 /usr/bin/python3.13 \
  && /usr/bin/python3.13 -m venv --without-pip /opt/synapse \
  && pip --python /opt/synapse/bin/python install --no-cache-dir --require-hashes --no-deps --only-binary :all: \
    -r /tmp/requirements.txt
# The manhole (an SSH Python shell, loaded only for a `manhole` listener) holds a fixed RSA key that secret scans
# flag. Removed before the copy, so no shipped layer has it and a manhole listener fails to start.
RUN rm /opt/synapse/lib/python3.13/site-packages/synapse/util/manhole.py \
  /opt/synapse/lib/python3.13/site-packages/synapse/util/__pycache__/manhole.cpython-313.pyc
# homeserver.yaml's media_store_path. The media repository is off, but Synapse still wants the folder.
RUN mkdir -p -m 0700 /stage/media

FROM gcr.io/distroless/python3-debian13@sha256:7fa0d47901299aa0017c9ef24b8306f72567889977242dce2316b5cb81a06a1f
LABEL org.opencontainers.image.source="https://github.com/unset-sh/unset"
LABEL org.opencontainers.image.licenses="AGPL-3.0-only"
COPY --from=build /opt/synapse /opt/synapse/
COPY --from=build --chown=991:991 /stage/ /data/
COPY unset_chat_policy /opt/synapse/lib/python3.13/site-packages/unset_chat_policy
# Synapse's own uid in upstream's image.
USER 991:991
EXPOSE 8008
HEALTHCHECK --interval=10s --timeout=3s --start-period=30s --retries=3 \
  CMD ["/opt/synapse/bin/python", "-c", "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8008/health', timeout=2)"]
ENTRYPOINT ["/opt/synapse/bin/python", "-m", "synapse.app.homeserver"]
