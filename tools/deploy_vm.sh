#!/usr/bin/env bash
# Installs chwisik's server on the Oracle VM (docs/DEVNOTES.md → The VM), from the committed files (HEAD):
#   vm/{chwisik-api,script-worker,gas-env,store,load,smtp,backup}.mjs -> /opt/chwisik-api   the host, its Apps Script
#                                                              stand-ins and the nightly off-site copy
#   apps-script/Code.gs, Oct2026.gs                            -> /opt/chwisik-api/server (unchanged)
#   apps-script/Index.html, Move.html                          -> /opt/chwisik-api/app (what doGet serves)
# From the PC (ssh as ubuntu, sudo) it also runs vm/setup.sh (user chwisik-api, folders; the CI's deploy login only when
# ~/.config/chwisik/ci_deploy.pub exists), installs vm/chwisik-api.service, vm/Caddyfile.chwisik as
# /etc/caddy/sites/chwisik.caddy, the backup timer (vm/chwisik-backup.{service,timer}, GitHub's host key
# vm/github_known_hosts; the deploy key /etc/chwisik-api/backup_key is made on the VM once and its public half printed:
# add it to kiiwoom8/chwisik-backup with write access) and /etc/chwisik-api/config.json {ownerEmail, apiUrl, execUrl, upstream,
# smtp?, mailRelay?} (ownerEmail from ~/.config/chwisik/owner-email, which tools/vm_move.py status writes; mailRelay from
# ~/.config/chwisik/mail-relay-key, which tools/vm_move.py mailkey writes: the VM's mail goes out through Apps Script's
# vmMail; smtp from ~/.config/chwisik/smtp.json {"user", "pass"} when it exists: a Gmail app password, used instead of the
# relay; neither ever in git). The service restarts
# only when something changed, Caddy reloads only when its file changed, then /api/ping must answer on the VM and
# through the public address.
#   --ci   CI (.github/workflows/deploy.yml): only the program files, as a tar to the deploy key's forced command
#          (user chwisikdeploy, /usr/local/bin/chwisik-ci-install); key in CHWISIK_VM_KEY (a file), host key pinned below.
# The mode (/var/lib/chwisik-api/mode: proxy until tools/vm_move.py moves the data) is never changed here.
#   CHWISIK_VM_HOST  the VM (default 132.145.120.208)
#   CHWISIK_VM_KEY   ssh key (default ~/.ssh/me_usage_oci, then ~/.ssh/me_usage_oci_book)
set -euo pipefail
cd "$(dirname "$0")/.."
HOST=${CHWISIK_VM_HOST:-132.145.120.208}
SITE=https://chwisik-132-145-120-208.sslip.io
UPSTREAM=https://script.google.com/macros/s/AKfycbzmsekRKq8HY5jqog-Dpb80yJqv-n3H4fZMItLZPISuM39M6RVyr3qOtqtz864YwlRKpw/exec
# the VM's ssh host key (ssh-keyscan -t ed25519 132.145.120.208), so CI never trusts another machine
HOSTKEY="132.145.120.208 ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIBcmi+cWnw5pyLmQP04oJNj9r8Cd8UsqQMo10ptKMqZS"
CI=0; [ "${1-}" = "--ci" ] && CI=1
KEY=${CHWISIK_VM_KEY:-}
if [ -z "$KEY" ]; then
  for k in "$HOME/.ssh/me_usage_oci" "$HOME/.ssh/me_usage_oci_book"; do [ -f "$k" ] && { KEY=$k; break; }; done
fi
[ -n "$KEY" ] || { echo "no ssh key for the VM (CHWISIK_VM_KEY, ~/.ssh/me_usage_oci)" >&2; exit 1; }

ST=$(mktemp -d)
trap 'rm -rf "$ST"' EXIT
mkdir -p "$ST/server" "$ST/app"
PROG="chwisik-api.mjs script-worker.mjs gas-env.mjs store.mjs load.mjs smtp.mjs backup.mjs"
for f in $PROG; do git show "HEAD:vm/$f" > "$ST/$f"; done
for f in Code.gs Oct2026.gs; do git show "HEAD:apps-script/$f" > "$ST/server/$f"; done
for f in Index.html Move.html; do git show "HEAD:apps-script/$f" > "$ST/app/$f"; done

if [ $CI = 1 ]; then
  KH=$(mktemp); echo "$HOSTKEY" > "$KH"
  tar -C "$ST" -czf - $PROG server app |
    ssh -i "$KEY" -o BatchMode=yes -o ConnectTimeout=20 -o UserKnownHostsFile="$KH" -o StrictHostKeyChecking=yes "chwisikdeploy@$HOST"
  rm -f "$KH"
else
  for f in chwisik-api.service chwisik-backup.service chwisik-backup.timer github_known_hosts Caddyfile.chwisik setup.sh ci-install; do git show "HEAD:vm/$f" > "$ST/$f"; done
  CONF="$HOME/.config/chwisik"
  [ -f "$CONF/ci_deploy.pub" ] && cp "$CONF/ci_deploy.pub" "$ST/ci_key.pub"
  EMAIL=${CHWISIK_OWNER_EMAIL:-}
  [ -z "$EMAIL" ] && [ -f "$CONF/owner-email" ] && EMAIL=$(tr -d ' \r\n' < "$CONF/owner-email")
  if [ -n "$EMAIL" ]; then
    SMTP=null; RELAY=null
    [ -f "$CONF/smtp.json" ] && SMTP=$(tr -d '\r\n' < "$CONF/smtp.json")
    [ -f "$CONF/mail-relay-key" ] && RELAY="\"$(tr -cd '0-9a-f' < "$CONF/mail-relay-key")\""
    printf '{"ownerEmail":"%s","apiUrl":"%s/api","execUrl":"%s/exec","upstream":"%s","smtp":%s,"mailRelay":%s}\n' "$EMAIL" "$SITE" "$SITE" "$UPSTREAM" "$SMTP" "$RELAY" > "$ST/config.json"
    chmod 600 "$ST/config.json"
  fi
  SSH=(ssh -i "$KEY" -o BatchMode=yes -o ConnectTimeout=15)
  "${SSH[@]}" "ubuntu@$HOST" 'rm -rf /tmp/chwisik-deploy && mkdir -m 700 /tmp/chwisik-deploy'
  scp -q -i "$KEY" -o BatchMode=yes -r "$ST"/. "ubuntu@$HOST:/tmp/chwisik-deploy/"
  "${SSH[@]}" "ubuntu@$HOST" 'set -e; cd /tmp/chwisik-deploy; trap "rm -rf /tmp/chwisik-deploy" EXIT
    bash setup.sh
    chg=0; O=root; id -u chwisikdeploy >/dev/null 2>&1 && O=chwisikdeploy
    for f in chwisik-api.mjs script-worker.mjs gas-env.mjs store.mjs load.mjs smtp.mjs backup.mjs github_known_hosts server/Code.gs server/Oct2026.gs app/Index.html app/Move.html; do
      sudo cmp -s $f /opt/chwisik-api/$f || { sudo install -o $O -g $O -m 644 $f /opt/chwisik-api/$f; chg=1; }
    done
    if [ -s config.json ]; then sudo cmp -s config.json /etc/chwisik-api/config.json || { sudo install -o root -g chwisik-api -m 640 config.json /etc/chwisik-api/config.json; chg=1; }; fi
    sudo test -s /etc/chwisik-api/config.json || { echo "no /etc/chwisik-api/config.json yet: run tools/vm_move.py status first (it writes ~/.config/chwisik/owner-email)" >&2; exit 1; }
    cmp -s chwisik-api.service /etc/systemd/system/chwisik-api.service || { sudo install -m 644 chwisik-api.service /etc/systemd/system/chwisik-api.service; sudo systemctl daemon-reload; chg=1; }
    sudo systemctl enable chwisik-api >/dev/null 2>&1
    for u in chwisik-backup.service chwisik-backup.timer; do
      cmp -s $u /etc/systemd/system/$u || { sudo install -m 644 $u /etc/systemd/system/$u; sudo systemctl daemon-reload; }
    done
    sudo systemctl enable --now chwisik-backup.timer >/dev/null 2>&1
    if ! sudo test -s /etc/chwisik-api/backup_key; then
      sudo ssh-keygen -q -t ed25519 -N "" -C "chwisik-vm-backup" -f /etc/chwisik-api/backup_key
      sudo chown chwisik-api:chwisik-api /etc/chwisik-api/backup_key /etc/chwisik-api/backup_key.pub
      sudo chmod 600 /etc/chwisik-api/backup_key
    fi
    echo "backup deploy key (kiiwoom8/chwisik-backup, write): $(sudo cat /etc/chwisik-api/backup_key.pub)"
    if [ $chg = 1 ] || ! systemctl is-active --quiet chwisik-api; then sudo systemctl restart chwisik-api; fi
    caddy=0
    if ! grep -q "^import /etc/caddy/sites/\*.caddy" /etc/caddy/Caddyfile; then
      printf "\n# other sites on this VM, one file each. A glob that matches no file is only a warning.\nimport /etc/caddy/sites/*.caddy\n" | sudo tee -a /etc/caddy/Caddyfile >/dev/null
      caddy=1
    fi
    cmp -s Caddyfile.chwisik /etc/caddy/sites/chwisik.caddy || { sudo install -m 644 Caddyfile.chwisik /etc/caddy/sites/chwisik.caddy; caddy=1; }
    if [ $caddy = 1 ]; then sudo caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null 2>&1; sudo systemctl reload caddy; fi
    for i in $(seq 1 15); do curl -fsS http://127.0.0.1:8793/api/ping >/dev/null && break || sleep 1; done
    curl -fsS http://127.0.0.1:8793/api/ping; echo'
fi
for i in $(seq 1 30); do curl -fsS "$SITE/api/ping" >/dev/null 2>&1 && break || sleep 2; done
echo "public: $(curl -fsS "$SITE/api/ping")"
echo "deployed $(git rev-parse --short HEAD) to $SITE"
