#!/usr/bin/env bash
# The move and the way back on the chat browser stack, for apps/web/e2e/staging-move/move.ts, which signs in before,
# between and after (README.md): product.sh before|move|back.
set -euo pipefail
# shellcheck source-path=SCRIPTDIR source=common.sh
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"
project=chatbrowser
apps=(api web door image-worker synapse)
was=$old/deploy/environments/chatbrowser
is=$root/deploy/environments/chatbrowser

# use <release>: the names both releases' compose.yaml start are that release's images.
use() {
  local app
  for app in "${apps[@]}"; do docker tag "unset-rehearsal-$app:$1" "unset-chatbrowser-$app:dev"; done
}

case ${1:-} in
  before)
    build "$old" old "${apps[@]}"
    build "$root" new "${apps[@]}"
    "$was/up.sh"
    # The same keys for the new release; it makes only what it finds missing.
    mkdir -p "$is/secrets"
    cp -p "$was"/secrets/* "$is/secrets/"
    store "$project" "$was/../staging/backup/targets.chatbrowser"
    mark "$project"
    ;;
  move)
    timed "Close the site and stop everything but the stores" only "$project" stores
    # From here to the new release nobody can send a message that the backup would miss.
    ! curl -sk -m 5 -o /dev/null https://127.0.0.1:8446/ || fail "something still answers"
    timed "Backup" backup
    timed "Drill" drill
    timed "Reset, killed half way and run again" reset "$project"
    discard "$project" web api openfga openfga-migrate image-worker
    docker network rm "${project}_images" > /dev/null
    use new
    CHATBROWSER_BUILD=0 timed "New release up, with its migrations" "$is/up.sh"
    ;;
  back)
    timed "Close the new release" only "$project" databases
    timed "Restore, killed half way and run again" restore "$project"
    discard "$project" web api image-worker
    docker network rm "${project}_images" > /dev/null
    use old
    cd "$was"
    UNSET_COMMIT=$(git rev-parse HEAD) timed "Old release up" docker compose up -d --wait
    timed "Until those deleted since the backup are deleted again" finish "$project"
    ;;
  *) fail "usage: product.sh before|move|back" ;;
esac
