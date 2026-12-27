"""Verify the artifact given to the signer, using only the Python standard library."""

import argparse
import importlib.util
import json
from pathlib import Path
import struct
import tempfile
import unittest
import xml.etree.ElementTree as ET
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location("builder", ROOT / "scripts/build-tizen-tv.py")
builder = importlib.util.module_from_spec(spec)
spec.loader.exec_module(builder)


class PackageTest(unittest.TestCase):
    def test_launchable_self_contained_unsigned_archive(self):
        with tempfile.TemporaryDirectory() as temp:
            output = builder.build(Path(temp) / "Moonfin-TV.wgt")
            with ZipFile(output) as archive:
                self.assertIsNone(archive.testzip())
                names = set(archive.namelist())
                ns = {"w": "http://www.w3.org/ns/widgets", "t": "http://tizen.org/ns/widgets"}
                manifest = ET.fromstring(archive.read("config.xml"))
                entry = manifest.find("w:content", ns).attrib["src"]
                self.assertIn(entry, names)
                self.assertIn(manifest.find("w:icon", ns).attrib["src"], names)
                self.assertEqual(manifest.find("t:application", ns).attrib["required_version"], "2.4")
                self.assertEqual(manifest.find("t:profile", ns).attrib["name"], "tv-samsung")
                privileges = {node.attrib["name"] for node in manifest.findall("t:privilege", ns)}
                self.assertEqual(privileges, {"http://tizen.org/privilege/internet", "http://tizen.org/privilege/tv.inputdevice", "http://developer.samsung.com/privilege/network.public"})
                self.assertEqual(json.loads(archive.read("config.json")), {"brandingName": "Moonfin", "defaultServerUrl": None, "serverCandidates": []})
                html = archive.read(entry).decode()
                self.assertEqual(entry, "index.html")
                self.assertEqual(html, (ROOT / "tizen/tv/index.html").read_text())
                self.assertNotIn("tv/index.html", names)
                self.assertNotIn("?tv=0", html)
                self.assertIn('$WEBAPIS/webapis/webapis.js', html)
                self.assertIn('<base href="client/">', html)
                self.assertLess(html.index('src="../platform.js"'), html.index('src="app.js'))
                self.assertEqual(archive.read("client/app.js"), (ROOT / "web/tv/app.js").read_bytes())
                self.assertIn('src="fredflix.svg"', html)
                self.assertEqual(archive.read("client/fredflix.svg"), (ROOT / "web/tv/fredflix.svg").read_bytes())
                for relative in ("client/core.js", "client/tv.css", "client/theme.css", "installed.js", "installed.css", "avplay.js", "discovery.js", "favicon.png", "LICENSE", "vendor/hls/hls.min.js", "vendor/hls/LICENSE", "vendor/core-js/core-js-bundle.min.js", "vendor/core-js/LICENSE"):
                    self.assertIn(relative, names)
                self.assertFalse(any("flutter" in name or "signature" in name or name.endswith((".p12", ".pem", ".env")) for name in names))
                self.assertEqual(struct.unpack(">II", archive.read("icon.png")[16:24]), (117, 117))
            copy = builder.build(Path(temp) / "copy.wgt")
            self.assertEqual(copy.read_bytes(), output.read_bytes())

    def test_optional_server_keeps_base_path_and_is_editable(self):
        server = builder.server_url("http://192.168.1.50:8096/jellyfin/")
        with tempfile.TemporaryDirectory() as temp:
            with ZipFile(builder.build(Path(temp) / "tv.wgt", server, ["https://example.com/jellyfin"])) as archive:
                config = json.loads(archive.read("config.json"))
                self.assertEqual(config["defaultServerUrl"], "http://192.168.1.50:8096/jellyfin")
                self.assertNotIn("forcedServerUrl", config)
                self.assertEqual(config["serverCandidates"], ["https://example.com/jellyfin"])

    def test_server_argument_rejects_credentials_and_invalid_addresses(self):
        for value in ("file:///etc/passwd", "https://user:secret@example.com", "https://example.com/?ApiKey=secret", "https://example.com/#secret", "http://host:0", "http://host:65536", "http://host/with space", "http://host/\\evil", "https://", "javascript:alert(1)"):
            with self.subTest(value=value), self.assertRaises(argparse.ArgumentTypeError):
                builder.server_url(value)
        self.assertEqual(builder.server_url("https://example.com/jellyfin"), "https://example.com/jellyfin")
        self.assertEqual(builder.server_url("http://[::1]:8096"), "http://[::1]:8096")


if __name__ == "__main__":
    unittest.main()
