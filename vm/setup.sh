#!/usr/bin/env bash
# chwisik on the Oracle VM, the parts that need root, idempotent (tools/deploy_vm.sh runs it on every deploy from the
# PC, in the staged folder; docs/DEVNOTES.md → The VM):
#   - user chwisik-api runs the service (its own user: chwisik's data stays apart from z's and the Aimon services');
#   - /opt/chwisik-api (program), /etc/chwisik-api (config, root:chwisik-api 750), /etc/caddy/sites.
# Only when a CI deploy key is staged (ci_key.pub): user chwisikdeploy, the CI's deploy login, whose key may only run
# /usr/local/bin/chwisik-ci-install (a forced command that replaces chwisik's program files and restarts the service;
# sudoers allows that one command).
set -euo pipefail
id -u chwisik-api >/dev/null 2>&1 || sudo useradd --system --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin chwisik-api
if [ -s ci_key.pub ]; then
  id -u chwisikdeploy >/dev/null 2>&1 || sudo useradd --create-home --shell /bin/bash chwisikdeploy
  sudo passwd -l chwisikdeploy >/dev/null 2>&1 || true
  cmp -s ci-install /usr/local/bin/chwisik-ci-install || sudo install -o root -g root -m 755 ci-install /usr/local/bin/chwisik-ci-install
  printf 'chwisikdeploy ALL=(root) NOPASSWD: /usr/bin/systemctl restart chwisik-api\n' > c-sudoers
  sudo visudo -cqf c-sudoers
  sudo cmp -s c-sudoers /etc/sudoers.d/chwisik-deploy || sudo install -o root -g root -m 440 c-sudoers /etc/sudoers.d/chwisik-deploy
  sudo install -d -o chwisikdeploy -g chwisikdeploy -m 700 /home/chwisikdeploy/.ssh
  printf 'restrict,command="/usr/local/bin/chwisik-ci-install" %s\n' "$(tr -d '\r\n' < ci_key.pub)" > authorized_keys
  sudo cmp -s authorized_keys /home/chwisikdeploy/.ssh/authorized_keys ||
    sudo install -o chwisikdeploy -g chwisikdeploy -m 600 authorized_keys /home/chwisikdeploy/.ssh/authorized_keys
fi
O=root; id -u chwisikdeploy >/dev/null 2>&1 && O=chwisikdeploy
sudo install -d -o $O -g $O -m 755 /opt/chwisik-api /opt/chwisik-api/server /opt/chwisik-api/app
sudo install -d -o root -g chwisik-api -m 750 /etc/chwisik-api
sudo install -d -m 755 /etc/caddy/sites
