# CLAUDE.md — 직원 취식 목록 (chwisik)

Instructions for Claude (and any other agent or person) working in this repo.

## Git rules — read first

1. **Always work on `main` and push to `main`.** No feature branches, no PRs, unless the owner asks for one.
2. **Every change is committed and pushed right away.** A change that only exists locally is not done.
   - The repo ships a `post-commit` hook (`.githooks/post-commit`) that pushes `main` to `origin` after every commit.
   - After cloning, run `scripts/setup-hooks.sh` once so the hook is active.
   - If the hook could not push (offline, auth), run `git push origin main` yourself before finishing.
3. **Before starting work, sync:** `git pull --rebase origin main`.
4. **Update the docs in the same commit as every change.** A change is not done until the docs match it:
   - `docs/HISTORY.md`: always add an entry for **every** change, however small (what changed and why; decisions; anything not verified). When the owner corrects or reverses something, also add it to **Owner preferences and past corrections** at the top of that file (what was wrong → what is right), so no agent repeats it. Read that section before changing anything.
   - `docs/DEVNOTES.md`: whenever behavior, sheets/columns, Script Properties, BGF calls, API/row shapes, menu or operations change. Bump its "Last updated" line.
   - `docs/CODEMAP.md`: whenever functions are added, renamed, removed or change role.
   - `docs/ROADMAP.md`: strike through items that got done; add new ideas the owner mentions.
   - `README.md` / this file: when the overview, layout or rules change.
5. **Every app build goes to GitHub Releases.** Any app made from this repo (Android now, others later) is built by CI and published as a release: its own versioned release (`android-1.<run>`) plus the moving `android-latest`; the iPhone app goes to TestFlight with a release `ios-1.<run>` (the IPA can't be installed from a release), and `ios-latest` holds the install steps. Don't hand out builds that aren't on Releases.
6. **Never commit secrets.** The BGF password lives only in the Apps Script project's Script Properties (`BGF_PW`), never in code, docs, or commit messages. If a secret is committed by mistake, tell the owner so the password can be changed.

## Code ↔ Apps Script ↔ GitHub

GitHub (`apps-script/`) is the source of truth for the code.
The server is moving from Google Apps Script (bound to the spreadsheet **직원 취식 목록**) to the owner's Oracle VM:
the same `apps-script/*.gs` files run there under `vm/` (docs/DEVNOTES.md → The VM). Every client talks to
`https://chwisik-132-145-120-208.sslip.io/api`; until `tools/vm_move.py move` runs, the VM forwards to Apps Script.

- **Auto-deploy is on.** Every push to `main` that touches `apps-script/` or `vm/` runs `.github/workflows/deploy.yml`:
  syntax check → `clasp push` → `clasp deploy` onto the existing web app deployment, and job `vm`: `node vm/test.mjs`
  → `tools/deploy_vm.sh --ci` (deploy key in secret `CHWISIK_VM_KEY`; the service restarts in about a second).
  So: commit + push = live. Check the run in the repo's **Actions** tab; a red run means nothing went live.
- Never commit data from the sheet or the VM (copies with the 전산 passwords stay in `~/.config/chwisik/` on the PC).
- `apps-script/appsscript.json` is the manifest (timezone, web app access = anyone). Keep `webapp.access` as `ANYONE_ANONYMOUS` or staff lose access.
- Do not edit code in the Apps Script editor. The next push from GitHub overwrites it. If someone did, run `clasp pull` (or copy it) into `apps-script/` and commit first.
- Commits that should not deploy (docs only) don't need anything: the workflow only runs when `apps-script/` or the deploy config changes.

## Where things are

Start with `docs/DEVNOTES.md`, then `docs/CODEMAP.md` for the code you are about to touch.

- `apps-script/Code.gs`: server. The stores (`STORES`, `CHAINS`), BGF login + nightly and live import (폐기 and 저회전상품철수), 출근일지, passwords, sheet setup, web app API.
- `apps-script/Move.html`: what the old `/exec` link shows now: sends people to the one staff link (GitHub Pages) with their store and names (`?stay=1` = the old page).
- `apps-script/Index.html`: the staff page (one-tap 취식 / 폐기, 저회전, 취소, 출근일지, monthly totals). The same file runs inside the Android app (it fetches it from the server), so keep it working in both modes: calls only through `run()`, new server functions listed in `apiFns_()`.
- `app/`: Android app shell (Capacitor) + installable page. `.github/workflows/android.yml` builds the APK on push to `app/**`. The signing key is never committed.
- `tests/`: `node tests/server.test.js` runs the server code against a mock of Apps Script (no Google, no BGF); `page-stub.py` makes a browser copy of the page with a fake server; `python tests/gallery_drag_test.py` drags photos in it and `python tests/gallery_view_test.py` checks the viewer's loading sign and `python tests/gallery_pdf_test.py` checks PDF upload and page turning (run all three after changing 사진첩). `python tests/cache_test.py` checks what is kept on the phone (run it after changing `MONTHS`, `lsSet`, the gate or 사진첩); `node tests/sw.test.js` checks `app/www/sw.js`.
- `docs/DEVNOTES.md`: what it does, live resources, sheets and columns, Script Properties, BGF protocol, API shapes, page behavior, operations, gotchas.
- `docs/CODEMAP.md`: function-by-function map of both files, data flows, recipes for common changes.
- `docs/HISTORY.md`: every change with commit id and reason.
- `docs/ROADMAP.md`: future plans (worker app, etc.).

## Conventions

- UI text is Korean. Write it plainly, the way staff talk.
- 취식 and 원가 record the **full name** (김성휘). 폐기 records the **first name only** (성휘). 원가 (third tag) is only for 관리자 / 매니저 names and, like 취식, only its owner (and 관리자 / 매니저) see it.
- 저회전 lines (폐기목록 column S = `저회전`) can be 취식, 원가 or 폐기 (폐기 = who handled it), and don't count as 미등록.
- **Stores.** Server code uses `store_()` to select the store. Use `sheet_(SH_…)` for sheets, `pget_` / `pset_` for store properties, `gget_` / `gset_` for shared properties and `ck_()` for store cache keys. Page code keeps store-specific data under `K(name)`. The full name links staff passwords and the monthly 근무 시간 and 직원별 취식 / 폐기 totals across stores.
- Code.gs functions without a trailing `_` are public (callable from the /exec link): check the caller in every new one, and list the ones the page uses in `apiFns_()`. Every public function that reads or writes data starts with `access_()` (Google account access; DEVNOTES → Access).
- Never type the BGF password anywhere; BGF's static form scripts (`/websrc/deploy/GJ/*.xfdl.js`) can be read without logging in.
- Keep the staff page working on a phone at ~360px width, with no login, and never wider than the screen even with big phone text (use `minmax(0, 1fr)` grid columns; DEVNOTES → Page behavior).
- Check JS syntax before pushing: `node --check` on Code.gs (copied to a `.js` file) and on the `<script>` block of Index.html. Run `node tests/server.test.js` after any Code.gs change.
