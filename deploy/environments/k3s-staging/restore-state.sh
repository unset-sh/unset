# shellcheck shell=bash
# How far a restore is, and what each step allows: restore.sh and deploy.sh both ask here, and only once they hold the
# lock `deploy-lock`, since before that another run can still change it. The ConfigMap `restore` keeps the step. From
# `opening` on members may be back, so there is no way back.
restore_steps="\
none start deploy
loading start back
switching start back
switched deploy open back
going-back back
back deploy open
opening open"
restore=""
restore_step=""
# restore_may <start|deploy|open|back>: reads the step, and stops unless it allows that.
restore_may() {
  [[ -n ${locked:-} ]] || { echo "How far a restore is counts only under the lock" >&2; exit 1; }
  restore=$(kubectl -n unset get configmap restore --ignore-not-found -o json) ||
    { echo "Could not read how far a restore is; stopped" >&2; exit 1; }
  restore_step=none
  if [[ -n $restore ]]; then restore_step=$(jq -r '.data.step // "unknown"' <<< "$restore"); fi
  [[ " $(sed -n "s/^$restore_step //p" <<< "$restore_steps") " != *" $1 "* ]] || return 0
  if [[ $restore_step == none ]]; then echo "No restore is under way" >&2
  elif [[ $restore_step == opening ]]; then echo "Nothing was changed: a restore is under way and is at \"opening\". Members may be back, so only ./restore.sh open goes on" >&2
  else echo "Nothing was changed: a restore is under way and is at \"$restore_step\" (README, Restore from the backup), and the edge stays closed" >&2; fi
  exit 1
}
