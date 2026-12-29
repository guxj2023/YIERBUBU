"""Exercise the install transaction with temporary stand-ins for both bundles."""
import importlib.util
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock, patch

script = Path(__file__).resolve().parents[1] / "scripts/install-dev-macos.py"
spec = importlib.util.spec_from_file_location("installer", script)
installer = importlib.util.module_from_spec(spec)
spec.loader.exec_module(installer)


class DevInstall(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.app = self.root / "YIERBUBU.app"
        self.source = self.root / "build"
        self.source.write_text("new")

        def verify(path, version=None):
            return "same certificate", path.read_text()

        def copy(args, check):
            command, src, dst = args
            self.assertEqual(command, "ditto")
            dst.write_text(src.read_text())

        def swap(stage):
            old = self.app.read_text()
            self.app.write_text(stage.read_text())
            stage.write_text(old)

        mocks = patch.multiple(installer, APP=self.app, verify=Mock(side_effect=verify),
                               swap=Mock(side_effect=swap), stop=Mock(return_value=True),
                               launch=Mock(return_value=123), subprocess=Mock(run=copy))
        mocks.start()
        self.addCleanup(mocks.stop)

    def test_install_then_replace(self):
        installer.stop.return_value = False
        self.assertEqual(installer.install(self.source, "1.0.0"), 123)
        self.assertEqual(self.app.read_text(), "new")
        self.source.write_text("updated")
        installer.install(self.source, "1.0.1")
        self.assertEqual(self.app.read_text(), "updated")
        self.assertEqual(set(self.root.iterdir()), {self.app, self.source})

    def test_signature_change_does_not_stop_running_app(self):
        self.app.write_text("old")
        installer.verify.side_effect = [("new certificate", "new"), ("old certificate", "old")]
        with self.assertRaisesRegex(RuntimeError, "签名"):
            installer.install(self.source, "1.0.0")
        installer.stop.assert_not_called()
        self.assertEqual(self.app.read_text(), "old")

    def test_failed_restart_restores_previous_app(self):
        self.app.write_text("old")
        installer.launch.side_effect = [RuntimeError("failed"), 456]
        with self.assertRaisesRegex(RuntimeError, "failed"):
            installer.install(self.source, "1.0.0")
        self.assertEqual(installer.launch.call_count, 2)
        self.assertEqual(self.app.read_text(), "old")
        self.assertEqual(set(self.root.iterdir()), {self.app, self.source})

    def test_failed_first_install_leaves_no_app(self):
        installer.stop.return_value = False
        installer.launch.side_effect = RuntimeError("failed")
        with self.assertRaisesRegex(RuntimeError, "failed"):
            installer.install(self.source, "1.0.0")
        self.assertEqual(list(self.root.iterdir()), [self.source])


if __name__ == "__main__":
    unittest.main()
