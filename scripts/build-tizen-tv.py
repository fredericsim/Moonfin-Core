#!/usr/bin/env python3
"""Build an unsigned WGT for Apps2Samsung to sign; no SDK or account needed."""

import argparse
import json
import os
from pathlib import Path
import re
import tempfile
from urllib.parse import urlsplit
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

ROOT = Path(__file__).resolve().parent.parent


def server_url(value):
    """Match the TV client's supported server URLs, without embedding credentials."""
    value = value.strip().rstrip("/")
    try:
        parts = urlsplit(value)
        valid = (
            re.fullmatch(r"https?://(?:\[[0-9a-fA-F:.]+\]|[a-zA-Z0-9._-]+)(?::[0-9]{1,5})?(?:/[^\s?#\\]*)?", value)
            and parts.hostname
            and not parts.username
            and not parts.password
            and (parts.port is None or 1 <= parts.port <= 65535)
        )
    except ValueError:
        valid = False
    if not valid:
        raise argparse.ArgumentTypeError("use an http:// or https:// Jellyfin server URL without credentials, query or fragment")
    return value


def build(output, server=None, fallback_servers=None):
    files = {}
    for name in ("config.xml", "icon.png", "index.html", "platform.js", "avplay.js", "discovery.js", "installed.js", "installed.css"):
        files[name] = (ROOT / "tizen/tv" / name).read_bytes()
    for name in ("core.js", "app.js", "tv.css", "theme.css", "fredflix.svg"):
        files["client/" + name] = (ROOT / "web/tv" / name).read_bytes()
    # Preserve ../vendor/ and ../config.json paths without bundling Flutter,
    # deployment settings, server credentials or unrelated web assets.
    for vendor, names in {
        "hls": ("hls.min.js", "LICENSE"),
        "core-js": ("core-js-bundle.min.js", "LICENSE", "README.md"),
    }.items():
        for name in names:
            files[f"vendor/{vendor}/{name}"] = (ROOT / "web/vendor" / vendor / name).read_bytes()
    files["favicon.png"] = (ROOT / "web/favicon.png").read_bytes()
    files["LICENSE"] = (ROOT / "LICENSE").read_bytes()
    files["config.json"] = (json.dumps({
        "brandingName": "Moonfin", "defaultServerUrl": server,
        "serverCandidates": fallback_servers or [],
    }, indent=2) + "\n").encode()

    output = Path(output)
    output.parent.mkdir(parents=True, exist_ok=True)
    # Stable ordering/timestamps make the unsigned archive reproducible. Write
    # atomically so a failed build cannot replace a previous usable package.
    temp_name = None
    try:
        with tempfile.NamedTemporaryFile(dir=output.parent, suffix=".wgt", delete=False) as temp:
            temp_name = temp.name
        with ZipFile(temp_name, "w", compression=ZIP_DEFLATED) as archive:
            for name, content in sorted(files.items()):
                entry = ZipInfo(name, date_time=(2026, 1, 1, 0, 0, 0))
                entry.compress_type = ZIP_DEFLATED
                entry.external_attr = 0o100644 << 16
                archive.writestr(entry, content)
        os.replace(temp_name, output)
    finally:
        if temp_name and os.path.exists(temp_name):
            os.unlink(temp_name)
    return output


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--server", type=server_url, help="optional default Jellyfin server address (editable on the TV)")
    parser.add_argument("--fallback-server", type=server_url, action="append", default=[], help="additional server address to try automatically (repeatable)")
    parser.add_argument("--output", type=Path, default=ROOT / "build/tizen/Moonfin-TV.wgt")
    args = parser.parse_args()
    output = build(args.output, args.server, args.fallback_server)
    print(f"Built {output} ({output.stat().st_size:,} bytes)")
    print("Unsigned: choose Tizen certificate in Apps2Samsung, then Install a file…")
    print("The TV must accept that certificate; this build does not bypass signing.")


if __name__ == "__main__":
    main()
