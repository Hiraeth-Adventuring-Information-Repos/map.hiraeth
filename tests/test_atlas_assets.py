import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from scripts import atlas_assets as assets


class AtlasAssetsTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        mock = patch.object(assets, "ROOT", self.root)
        mock.start()
        self.addCleanup(mock.stop)
        self.files = assets.files("Test-Map")
        for p in self.files:
            path = self.root / "staged" / p
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(p.encode())
        self.manifest = assets.prepare("Test-Map", self.root / "staged")
        self.source = (
            self.manifest.parent / json.loads(self.manifest.read_text())["tag"]
        )

    def test_only_four_binary_inputs(self):
        assets.restore(self.manifest, self.source)
        for p in self.files:
            self.assertEqual((self.root / p).read_bytes(), p.encode())
        with patch.object(assets.subprocess, "run") as fetch:
            assets.restore(self.manifest)
            fetch.assert_not_called()

    def test_reject_before_replacing_any_inputs(self):
        (self.source / "7.webps").write_bytes(b"broken")
        with self.assertRaisesRegex(ValueError, "Checksum mismatch"):
            assets.restore(self.manifest, self.source)
        self.assertFalse((self.root / self.files[0]).exists())

    def test_release_pin(self):
        data = json.loads(self.manifest.read_text())
        data["tag"] = "different"
        self.manifest.write_text(json.dumps(data))
        with self.assertRaisesRegex(ValueError, "identifier"):
            assets.restore(self.manifest, self.source)

    def test_manifest_does_not_overwrite_tracked_files(self):
        (self.root / ".git").mkdir()
        with (
            patch.object(assets.subprocess, "check_output", return_value=self.files[0]),
            self.assertRaisesRegex(ValueError, "still tracked"),
        ):
            assets.restore(self.manifest, self.source)
        self.assertFalse((self.root / self.files[0]).exists())

    def test_fetch(self):
        def download(args, check):
            self.assertTrue(check)
            self.assertEqual(args[:3], ["gh", "release", "download"])
            self.assertEqual(args[3], self.source.name)
            self.assertEqual(args.count("--pattern"), 4)
            for p in self.source.iterdir():
                (Path(args[5]) / p.name).write_bytes(p.read_bytes())

        with patch.object(assets.subprocess, "run", side_effect=download):
            assets.restore(self.manifest)
        self.assertTrue((self.root / self.files[-1]).is_file())
