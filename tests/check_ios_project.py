"""Checks the iOS project `npx cap add ios` made, without a Mac (job `check` in .github/workflows/ios.yml).

Run in app/ after `npx cap add ios`: `python ../tests/check_ios_project.py`. It covers what the Mac build relies on; it does not compile Swift.
"""
import json
import plistlib
import struct
import sys
from pathlib import Path

APP = Path("ios/App/App")
bad = []


def need(ok, what):
    print(("ok   " if ok else "FAIL ") + what)
    if not ok:
        bad.append(what)


def png(path):
    """(width, height, color type) from the PNG header; color type 2 = RGB without alpha."""
    if not path.is_file():
        return None
    head = path.read_bytes()[:26]
    if head[:8] != b"\x89PNG\r\n\x1a\n":
        return None
    return struct.unpack(">II", head[16:24]) + (head[25],)


config = json.loads(Path("capacitor.config.json").read_text(encoding="utf-8"))

# App.xcworkspace is completed by `pod install`, which only runs on the Mac
for f in ("Podfile", "App.xcodeproj/project.pbxproj", "App/AppDelegate.swift"):
    need((APP.parent / f).is_file(), f"project file {f}")
for f in ("index.html", "page.html", "login.html"):
    need((APP / "public" / f).is_file(), f"page file {f}")

plist = plistlib.loads((APP / "Info.plist").read_bytes())
need(plist.get("CFBundleDisplayName") == config["appName"], "Info.plist: app name")
# the build only does `Set` on these two, which fails when the key is missing
for key in ("CFBundleShortVersionString", "CFBundleVersion"):
    need(key in plist, f"Info.plist: {key}")
# and only `Add` on this one, which fails when the key is there
need("ITSAppUsesNonExemptEncryption" not in plist, "Info.plist: ITSAppUsesNonExemptEncryption not there yet")

icons = APP / "Assets.xcassets"
need((icons / "AppIcon.appiconset/AppIcon-512@2x.png").is_file(), "icon slot AppIcon-512@2x.png")
need(any(icons.glob("Splash.imageset/*.png")), "launch screen slot")
need(png(Path("ios-res/AppIcon-512@2x.png")) == (1024, 1024, 2), "our icon: 1024 x 1024 without alpha")
need((png(Path("ios-res/splash-2732x2732.png")) or ())[:2] == (2732, 2732), "our launch screen: 2732 x 2732")

if bad:
    sys.exit(f"{len(bad)} problem(s): " + "; ".join(bad))
