#!/usr/bin/env node
// The off-site copy of chwisik's data (docs/DEVNOTES.md → The VM, Backups): run nightly on the VM by
// chwisik-backup.timer as user chwisik-api. Asks the running server for every sheet (GET /api/backup, the VM itself
// only; Script Properties without keys, salts and the 전산 passwords) and commits it as dump.json to the private repo
// kiiwoom8/chwisik-backup through a deploy key (/etc/chwisik-api/backup_key, write access to that repo only). One row
// per line, so git keeps each night as a small diff. Restore: `node load.mjs dump.json --force` (the service stopped);
// then the 전산 passwords again (관리) and every phone signs in again (a new ACCESS_KEY is made). Node 18+ only.
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { spawnSync } from 'node:child_process';

const DIR = process.env.CHWISIK_BACKUP_DIR || '/var/lib/chwisik-api/backup-git';
const REPO = process.env.CHWISIK_BACKUP_REPO || 'git@github.com:kiiwoom8/chwisik-backup.git';
const KEY = process.env.CHWISIK_BACKUP_KEY || '/etc/chwisik-api/backup_key';
const HOSTS = process.env.CHWISIK_BACKUP_HOSTS || '/opt/chwisik-api/github_known_hosts';
const env = Object.assign({}, process.env, {
  GIT_SSH_COMMAND: `ssh -i ${KEY} -o IdentitiesOnly=yes -o UserKnownHostsFile=${HOSTS} -o StrictHostKeyChecking=yes -o BatchMode=yes`,
  GIT_AUTHOR_NAME: 'chwisik VM', GIT_AUTHOR_EMAIL: 'chwisik-vm@users.noreply.github.com',
  GIT_COMMITTER_NAME: 'chwisik VM', GIT_COMMITTER_EMAIL: 'chwisik-vm@users.noreply.github.com', HOME: '/tmp'
});
function git(...args) {
  const r = spawnSync('git', args, { cwd: DIR, env, encoding: 'utf8' });
  if (r.status !== 0) throw new Error('git ' + args[0] + ': ' + (r.stderr || r.stdout).trim().slice(-400));
  return r.stdout;
}
function get(url) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, { timeout: 120000 }, (res) => {
      const c = [];
      res.on('data', d => c.push(d));
      res.on('end', () => resolve(Buffer.concat(c).toString('utf8')));
    });
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error('timeout')));
  });
}
/** JSON with one sheet row per line */
function format(d) {
  const j = (v) => JSON.stringify(v);
  const rows = (a) => (a.length ? '[\n' + a.map(r => '    ' + j(r)).join(',\n') + '\n   ]' : '[]');
  const sheets = d.sheets.map(s => '  {"name": ' + j(s.name) + ', "maxRows": ' + s.maxRows + ', "maxCols": ' + s.maxCols + ', "frozen": ' + s.frozen +
    ',\n   "values": ' + rows(s.values) + ',\n   "display": ' + rows(s.display) + ',\n   "formats": ' + rows(s.formats) +
    ',\n   "formulas": ' + rows(s.formulas) + '}');
  const props = Object.keys(d.props).sort().map(k => '  ' + j(k) + ': ' + j(d.props[k]));
  return '{"title": ' + j(d.title) + ', "host": "vm-backup", "at": ' + d.at + ',\n "props": {\n' + props.join(',\n') + '\n },\n "sheets": [\n' + sheets.join(',\n') + '\n ]}\n';
}
const README = '# chwisik backup (private)\n\nWritten every night at 03:30 KST by kiiwoom8/chwisik `vm/backup.mjs` on the VM: every sheet of\n' +
  'the staff data and the Script Properties without keys, salts and the 전산 passwords. Restore: kiiwoom8/chwisik\n' +
  'docs/DEVNOTES.md → The VM → Backups. Never make this repository public.\n';

const out = JSON.parse(await get('http://127.0.0.1:8793/api/backup'));
if (!out.ok) throw new Error('backup: ' + out.err);
const d = out.r;
if (!fs.existsSync(path.join(DIR, '.git'))) {
  fs.mkdirSync(DIR, { recursive: true, mode: 0o700 });
  const r = spawnSync('git', ['clone', '-q', REPO, DIR], { env, encoding: 'utf8' });
  if (r.status !== 0) throw new Error('git clone: ' + (r.stderr || '').trim().slice(-400));
}
const hasCommits = spawnSync('git', ['rev-parse', '-q', '--verify', 'HEAD'], { cwd: DIR, env }).status === 0;
if (hasCommits) git('pull', '-q', '--ff-only');
const text = format(d);
JSON.parse(text);   // the file must stay valid JSON
fs.writeFileSync(path.join(DIR, 'dump.json'), text);
fs.writeFileSync(path.join(DIR, 'README.md'), README);
git('add', 'dump.json', 'README.md');
if (spawnSync('git', ['diff', '--cached', '--quiet'], { cwd: DIR, env }).status === 0) { console.log('backup: nothing changed'); process.exit(0); }
const rows = d.sheets.reduce((n, s) => n + s.values.length, 0);
git('commit', '-q', '-m', 'backup ' + new Date(d.at).toISOString().slice(0, 16) + 'Z: ' + d.sheets.length + ' sheets, ' + rows + ' rows');
git('push', '-q', 'origin', 'HEAD:main');
console.log('backup: pushed ' + d.sheets.length + ' sheets, ' + rows + ' rows, ' + text.length + ' bytes');
