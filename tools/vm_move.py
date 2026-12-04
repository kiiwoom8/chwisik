#!/usr/bin/env python3
"""Moves chwisik's server from Apps Script to the Oracle VM, and back (docs/DEVNOTES.md → The VM).

    python -X utf8 tools/vm_move.py status
    python -X utf8 tools/vm_move.py rehearse            a copy (not frozen) loaded on this PC and compared; changes nothing
    python -X utf8 tools/vm_move.py move [--yes]
    python -X utf8 tools/vm_move.py rollback [--yes]
    python -X utf8 tools/vm_move.py time                how long the app's calls take on Apps Script and on the VM
    python -X utf8 tools/vm_move.py mailkey             a new mail relay key: Apps Script (MAIL_KEY) + ~/.config/chwisik/
                                                        mail-relay-key (tools/deploy_vm.sh puts it in the VM's config)
    python -X utf8 tools/vm_move.py mailtest            a signed relay request, dry (checked by Apps Script, nothing sent)

Needs: the move key (~/.config/chwisik/move-key; its sha-256 is VM_KEY_HASH in Code.gs), the VM service installed
(tools/deploy_vm.sh) and an ssh key for the VM (CHWISIK_VM_KEY, else ~/.ssh/me_usage_oci, ~/.ssh/me_usage_oci_book).
Node on this PC for `rehearse`. Standard library only. Nothing is written to the repository: the copies (Script
Properties with the 전산 passwords and keys, every sheet) go to ~/.config/chwisik/move-<time>/ (mode 700) and to the
VM's data folder only.

The comparison: as the owner (a device key made in memory from the copied ACCESS_KEY), getInit and getMonth of every
month for every store, on both servers, the answers compared field by field (the same code over the same data must
answer the same).

move      0 the VM answers in proxy mode; Apps Script answers and has not moved
          1 freeze Apps Script (vmFreeze: writes answer '잠시 점검 중', the page retries; reads still answer)
          2 copy: vmDump (every Script Property, every sheet: values, display text, formats, formulas)
          3 load it on the VM (service stopped, vm/load.mjs --force --frozen, then --check cell by cell), start it
          4 compare the answers of both servers
          5 vmMove(<VM>/api) on Apps Script: it forwards every call to the VM, drops its triggers, unfreezes, renames
            the spreadsheet (archive); then the VM unfreezes: it is the server from now on
          6 refreshNow on every store through the VM: BGF answers the VM
          A failure before step 5 unfreezes Apps Script and puts the VM back in proxy mode; nothing else changes.
rollback  the VM freezes, its data (vmDump) is written into the spreadsheet (vmLoad), vmMove('') (Apps Script serves
          again: triggers back, name back), Apps Script unfreezes, the VM goes back to proxy mode (its data stays, frozen).
"""
import argparse
import base64
import hashlib
import hmac
import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import urllib.request
from pathlib import Path

APPS_SCRIPT = "https://script.google.com/macros/s/AKfycbzmsekRKq8HY5jqog-Dpb80yJqv-n3H4fZMItLZPISuM39M6RVyr3qOtqtz864YwlRKpw/exec"
SITE = os.environ.get("CHWISIK_VM_SITE", "https://chwisik-132-145-120-208.sslip.io")
VM_API = SITE + "/api"
VM = os.environ.get("CHWISIK_VM", "ubuntu@132.145.120.208")
HOME = Path(os.environ.get("USERPROFILE", os.path.expanduser("~")))
CONF = HOME / ".config" / "chwisik"
ROOT = Path(__file__).resolve().parent.parent
DATA = "/var/lib/chwisik-api"


def move_key():
    p = CONF / "move-key"
    if not p.exists():
        sys.exit("no move key (~/.config/chwisik/move-key)")
    return p.read_text(encoding="utf-8").strip()


def ssh_key():
    k = os.environ.get("CHWISIK_VM_KEY")
    if k:
        return k
    for name in ("me_usage_oci", "me_usage_oci_book"):
        p = HOME / ".ssh" / name
        if p.exists():
            return str(p)
    sys.exit("no ssh key for the VM (CHWISIK_VM_KEY, ~/.ssh/me_usage_oci)")


def ssh(cmd, check=True):
    r = subprocess.run(["ssh", "-i", ssh_key(), "-o", "BatchMode=yes", "-o", "ConnectTimeout=15", VM, cmd],
                       capture_output=True, text=True, encoding="utf-8", errors="replace")
    if check and r.returncode:
        raise RuntimeError("ssh failed: " + (r.stderr or r.stdout).strip()[-600:])
    return r.stdout


def post(url, body, timeout=330, tries=3):
    data = json.dumps(body, ensure_ascii=False).encode("utf-8")
    last = None
    for i in range(tries):
        try:
            req = urllib.request.Request(url, data=data, method="POST",
                                         headers={"Content-Type": "text/plain;charset=utf-8", "User-Agent": "chwisik-vm-move"})
            with urllib.request.urlopen(req, timeout=timeout) as r:
                return json.loads(r.read().decode("utf-8"))
        except (OSError, TimeoutError, ValueError) as e:
            last = e
            time.sleep(2 * (i + 1))
    raise RuntimeError(f"{body.get('fn')}: {last}")


def vm_fn(url, fn, *args):
    """a move-tool call (Code.gs VM_FNS_), the move key first"""
    out = post(url, {"fn": fn, "args": [move_key()] + list(args)})
    if not out.get("ok"):
        raise RuntimeError(f"{fn}: {out.get('err')}")
    return out.get("r")


def owner_dev(props, email):
    """the owner's device key, as Code.gs accDev_ makes it (HMAC of the copied ACCESS_KEY); only in memory"""
    sig = hmac.new(props["ACCESS_KEY"].encode("utf-8"), ("g|" + email).encode("utf-8"), hashlib.sha256).digest()
    return "g:" + email + ":" + base64.urlsafe_b64encode(sig).decode().rstrip("=")[:32]


def api(url, fn, args, store, dev):
    t = time.time()
    out = post(url, {"fn": fn, "args": args, "store": store, "dev": dev})
    return out, time.time() - t


def months_of(dump):
    """every month that has lines or shifts (the 월 column of 폐기목록 / 출근일지 sheets)"""
    ms = set()
    for s in dump["sheets"]:
        if not s["display"]:
            continue
        head = s["display"][0]
        if "월" in head and (s["name"].endswith("폐기목록") or s["name"].endswith("출근일지")):
            c = head.index("월")
            for row in s["display"][1:]:
                if c < len(row) and len(row[c]) == 7 and row[c][4] == "-":
                    ms.add(row[c])
    return sorted(ms)


def diff(a, b, path="", out=None):
    out = [] if out is None else out
    if isinstance(a, dict) and isinstance(b, dict):
        for k in sorted(set(a) | set(b)):
            if k not in a or k not in b:
                out.append(path + "/" + k + (" only on Apps Script" if k in a else " only on the VM"))
            else:
                diff(a[k], b[k], path + "/" + k, out)
    elif isinstance(a, list) and isinstance(b, list):
        if len(a) != len(b):
            out.append(f"{path}: {len(a)} vs {len(b)} entries")
        for i, (x, y) in enumerate(zip(a, b)):
            diff(x, y, f"{path}[{i}]", out)
    elif a != b:
        out.append(f"{path}: {json.dumps(a, ensure_ascii=False)[:80]} vs {json.dumps(b, ensure_ascii=False)[:80]}")
    return out


# fields that may differ for reasons other than the data (answer timing); a path is ignored when it ends with one
VOLATILE = ("/now", "/at", "/ms")


def compare(dump, owner, a_url, b_url, label_b="VM"):
    dev = owner_dev(dump["props"], owner)
    init, _ = api(a_url, "getInit", ["", ""], None, dev)
    if not init.get("ok"):
        raise RuntimeError("getInit on Apps Script: " + str(init.get("err")))
    stores = [s["id"] for s in init["r"].get("stores", [])] or [None]
    months = months_of(dump)
    bad, n, ta, tb = [], 0, 0.0, 0.0
    for st in stores:
        calls = [("getInit", ["", ""])] + [("getMonth", [m, "", True, "", ""]) for m in months]
        for fn, args in calls:
            ra, da = api(a_url, fn, args, st, dev)
            rb, db = api(b_url, fn, args, st, dev)
            ta += da; tb += db; n += 1
            d = [x for x in diff(ra, rb) if not any(x.split(":")[0].endswith(v) for v in VOLATILE)]
            if d:
                bad.append(f"{st} {fn} {args[0] if args else ''}: " + "; ".join(d[:6]) + (f" (+{len(d) - 6})" if len(d) > 6 else ""))
    print(f"  compared {n} answers ({len(stores)} stores x {len(months) + 1} calls): "
          f"Apps Script {ta / max(n, 1):.2f} s, {label_b} {tb / max(n, 1):.2f} s on average")
    return bad


def save(dump, name):
    d = CONF / ("move-" + time.strftime("%Y%m%d-%H%M%S"))
    d.mkdir(parents=True, exist_ok=True)
    try:
        os.chmod(d, 0o700)
    except OSError:
        pass
    p = d / name
    p.write_text(json.dumps(dump, ensure_ascii=False), encoding="utf-8")
    return p


def status():
    a = vm_fn(APPS_SCRIPT, "vmState")
    print("Apps Script:", json.dumps(a, ensure_ascii=False))
    if a.get("owner"):
        CONF.mkdir(parents=True, exist_ok=True)
        (CONF / "owner-email").write_text(a["owner"] + "\n", encoding="utf-8")
    try:
        with urllib.request.urlopen(VM_API + "/ping", timeout=20) as r:
            ping = json.loads(r.read().decode("utf-8"))
        print("VM ping:", json.dumps(ping))
        if ping.get("mode") == "local":
            print("VM:", json.dumps(vm_fn(VM_API, "vmState"), ensure_ascii=False))
    except OSError as e:
        print("VM: no answer (" + str(e) + ")")
    return a


def free_port():
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    p = s.getsockname()[1]
    s.close()
    return p


def rehearse():
    a = status()
    owner = a["owner"]
    print("1 copy (not frozen; staff keep working)")
    t = time.time()
    dump = vm_fn(APPS_SCRIPT, "vmDump", True)
    p = save(dump, "rehearse.json")
    size = p.stat().st_size
    print(f"  {len(dump['sheets'])} sheets, {sum(len(s['values']) for s in dump['sheets'])} rows, "
          f"{len(dump['props'])} properties, {size / 1e6:.1f} MB in {time.time() - t:.1f} s -> {p}")
    tmp = Path(tempfile.mkdtemp(prefix="chwisik-rehearse-"))
    try:
        data = tmp / "data"
        print("2 load on this PC and check every cell")
        for extra in ([], ["--check"]):
            r = subprocess.run(["node", str(ROOT / "vm" / "load.mjs"), str(p), "--data", str(data)] + extra,
                               capture_output=True, text=True, encoding="utf-8")
            print("  " + (r.stdout or r.stderr).strip()[:600])
            if r.returncode:
                raise RuntimeError("load.mjs " + " ".join(extra) + " failed")
        print("3 the server on this PC (no triggers, BGF unreachable) vs Apps Script")
        port = free_port()
        env = dict(os.environ, CHWISIK_API_PORT=str(port), CHWISIK_API_DATA=str(data), CHWISIK_API_CONFIG=str(tmp / "none.json"),
                   CHWISIK_API_SERVER=str(ROOT / "apps-script"), CHWISIK_API_APP=str(ROOT / "apps-script"), TZ="Asia/Seoul",
                   CHWISIK_API_TEST_CFG=json.dumps({"ownerEmail": owner, "noTriggers": True, "apiUrl": VM_API, "execUrl": SITE + "/exec",
                                                    "rewrite": {"https://store.bgfretail.com": "http://127.0.0.1:9"}}))
        log = open(tmp / "server.log", "w", encoding="utf-8")
        srv = subprocess.Popen(["node", str(ROOT / "vm" / "chwisik-api.mjs")], env=env, stdout=log, stderr=subprocess.STDOUT)
        try:
            local = f"http://127.0.0.1:{port}/api"
            for _ in range(100):
                try:
                    urllib.request.urlopen(local + "/ping", timeout=2).read()
                    break
                except OSError:
                    time.sleep(0.2)
            bad = compare(dump, owner, APPS_SCRIPT, local, "this PC")
        finally:
            srv.terminate()
            srv.wait(10)
            log.close()
        if bad:
            print(f"  {len(bad)} answers differ (staff may have changed something since the copy):")
            for b in bad[:40]:
                print("   ", b)
        else:
            print("  every answer is the same")
        print("server log:\n" + (tmp / "server.log").read_text(encoding="utf-8")[-1500:])
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def vm_mode(mode, restart=True):
    ssh(f"echo {mode} | sudo tee {DATA}/mode >/dev/null; sudo chown chwisik-api:chwisik-api {DATA}/mode; sudo chmod 600 {DATA}/mode"
        + ("; sudo systemctl restart chwisik-api" if restart else ""))
    if restart:
        wait_ping(mode)


def wait_ping(mode):
    for _ in range(40):
        try:
            with urllib.request.urlopen(VM_API + "/ping", timeout=5) as r:
                if json.loads(r.read().decode("utf-8")).get("mode") == mode:
                    return
        except OSError:
            pass
        time.sleep(1)
    raise RuntimeError("the VM does not answer in " + mode + " mode")


def move(yes):
    a = status()
    owner = a["owner"]
    if a.get("moved"):
        sys.exit("Apps Script already forwards to " + a["moved"])
    with urllib.request.urlopen(VM_API + "/ping", timeout=20) as r:
        if json.loads(r.read().decode("utf-8")).get("mode") != "proxy":
            sys.exit("the VM is not in proxy mode")
    if not yes and input("Move chwisik to the VM now? Staff see '잠시 점검 중' for about a minute. [y/N] ").strip().lower() != "y":
        sys.exit("not moved")
    t0 = time.time()
    frozen = False
    try:
        print("1 freeze Apps Script")
        vm_fn(APPS_SCRIPT, "vmFreeze", True)
        frozen = True
        print("2 copy")
        dump = vm_fn(APPS_SCRIPT, "vmDump", False)
        p = save(dump, "dump.json")
        print(f"  {len(dump['sheets'])} sheets, {sum(len(s['values']) for s in dump['sheets'])} rows, {len(dump['props'])} properties -> {p}")
        print("3 load on the VM")
        subprocess.run(["scp", "-q", "-i", ssh_key(), "-o", "BatchMode=yes", str(p), VM + ":/tmp/chwisik-dump.json"], check=True)
        out = ssh("set -e; cd /; trap 'rm -f /tmp/chwisik-dump.json' EXIT; sudo systemctl stop chwisik-api; "
                  f"sudo install -o chwisik-api -g chwisik-api -m 600 /tmp/chwisik-dump.json {DATA}/in.json; "
                  f"sudo -u chwisik-api node /opt/chwisik-api/load.mjs {DATA}/in.json --data {DATA} --force --frozen; "
                  f"sudo -u chwisik-api node /opt/chwisik-api/load.mjs {DATA}/in.json --data {DATA} --check; "
                  f"sudo rm -f {DATA}/in.json {DATA}/sched.json; sudo systemctl start chwisik-api")
        print("  " + out.strip().replace("\n", "\n  "))
        wait_ping("local")
        print("4 compare")
        bad = compare(dump, owner, APPS_SCRIPT, VM_API)
        if bad:
            for b in bad[:40]:
                print("   ", b)
            raise RuntimeError(f"{len(bad)} answers differ")
        print("  every answer is the same")
        print("5 Apps Script forwards to the VM; the VM is the server")
        vm_fn(APPS_SCRIPT, "vmMove", VM_API)
        frozen = False
        vm_fn(VM_API, "vmFreeze", False)
        print(f"  moved in {time.time() - t0:.0f} s")
    except BaseException as e:
        print("FAILED:", e)
        if frozen:
            print("  back: the VM to proxy mode, Apps Script unfrozen")
            try:
                vm_mode("proxy")
            finally:
                vm_fn(APPS_SCRIPT, "vmFreeze", False)
        raise
    print("6 BGF from the VM (refreshNow per store)")
    dev = owner_dev(dump["props"], owner)
    init, _ = api(VM_API, "getInit", ["", ""], None, dev)
    for s in init["r"].get("stores", []):
        r, dt = api(VM_API, "refreshNow", [], s["id"], dev)
        print(f"  {s['id']}: {json.dumps(r, ensure_ascii=False)[:200]} ({dt:.1f} s)")
    status()


def rollback(yes):
    a = vm_fn(APPS_SCRIPT, "vmState")
    if not a.get("moved"):
        sys.exit("Apps Script has not moved")
    if not yes and input("Move chwisik back to Apps Script? [y/N] ").strip().lower() != "y":
        sys.exit("not moved back")
    print("1 freeze the VM, copy its data")
    vm_fn(VM_API, "vmFreeze", True)
    dump = vm_fn(VM_API, "vmDump", False)
    print("  ->", save(dump, "vm-dump.json"))
    print("2 into the spreadsheet")
    vm_fn(APPS_SCRIPT, "vmFreeze", True)
    print("  ", vm_fn(APPS_SCRIPT, "vmLoad", dump))
    vm_fn(APPS_SCRIPT, "vmMove", "")
    vm_fn(APPS_SCRIPT, "vmFreeze", False)
    print("3 the VM back to proxy mode (its data stays, frozen)")
    vm_mode("proxy")
    status()


def timing():
    a = vm_fn(APPS_SCRIPT, "vmState")
    dump_dir = sorted(CONF.glob("move-*"))
    files = [f for d in reversed(dump_dir) for f in (d / "dump.json", d / "rehearse.json") if f.exists()]
    if not files:
        sys.exit("no copy yet (rehearse first): the owner key comes from it")
    dump = json.loads(files[0].read_text(encoding="utf-8"))
    dev = owner_dev(dump["props"], a["owner"])
    month = time.strftime("%Y-%m")
    for name, url in (("Apps Script", APPS_SCRIPT), ("VM", VM_API)):
        for fn, args in (("getInit", ["", ""]), ("getMonth", [month, "", True, "", ""]), ("getMonth", [month, "", False, "", ""])):
            ts = []
            for _ in range(3):
                r, dt = api(url, fn, args, None, dev)
                ts.append(dt)
            print(f"{name:12} {fn} {'fresh' if args[2:3] == [True] else ''}: {min(ts):.2f} s best, {sum(ts) / 3:.2f} s average"
                  + ("" if r.get("ok") else "  (" + str(r.get("err"))[:80] + ")"))


def mailkey():
    k = os.urandom(32).hex()
    print("Apps Script:", vm_fn(APPS_SCRIPT, "vmMailKey", k))
    p = CONF / "mail-relay-key"
    p.write_text(k + "\n", encoding="utf-8")
    print("saved", p, "- now run: bash tools/deploy_vm.sh")


def mailtest():
    k = (CONF / "mail-relay-key").read_text(encoding="utf-8").strip()
    at = int(time.time() * 1000)
    subject, body = "[직원 취식 목록] 메일 중계 확인", "dry run from tools/vm_move.py"
    sig = base64.urlsafe_b64encode(hmac.new(k.encode(), f"{at}|{subject}|{body}".encode("utf-8"), hashlib.sha256).digest()).decode().rstrip("=")
    out = post(APPS_SCRIPT, {"fn": "vmMail", "args": [at, sig, subject, body, True]}, tries=1)
    print("Apps Script:", json.dumps(out, ensure_ascii=False))
    with urllib.request.urlopen(VM_API + "/stats", timeout=20) as r:
        print("VM mail:", json.loads(r.read().decode("utf-8")).get("mails"))


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("cmd", choices=["status", "rehearse", "move", "rollback", "time", "mailkey", "mailtest"])
    ap.add_argument("--yes", action="store_true")
    o = ap.parse_args()
    if o.cmd == "status":
        status()
    elif o.cmd == "rehearse":
        rehearse()
    elif o.cmd == "move":
        move(o.yes)
    elif o.cmd == "rollback":
        rollback(o.yes)
    elif o.cmd == "mailkey":
        mailkey()
    elif o.cmd == "mailtest":
        mailtest()
    else:
        timing()


if __name__ == "__main__":
    main()
