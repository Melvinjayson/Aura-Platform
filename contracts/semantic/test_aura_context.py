import json
import subprocess
import sys
import unittest
from pathlib import Path
from aura_context import context

ROOT = Path(__file__).resolve().parent

class AuraContextTests(unittest.TestCase):
    def test_explicit_context(self):
        graph = context(ROOT / "fixture.json", tenant_id="demo-tenant", workspace_id="demo-workspace", approved_sources=["src-1"], max_classification="internal", as_of="2026-11-29T00:00:00Z")
        self.assertIn("evidence-1", {entity["id"] for entity in graph["entities"]})

    def test_cli_labels_untrusted_and_synthetic(self):
        run = subprocess.run([sys.executable, str(ROOT / "aura_context.py"), str(ROOT / "fixture.json"), "--tenant", "demo-tenant", "--workspace", "demo-workspace", "--source", "src-1", "--max-classification", "internal", "--as-of", "2026-11-29T00:00:00Z"], capture_output=True, text=True, check=True)
        output = json.loads(run.stdout)
        self.assertEqual(output["mode"], "synthetic")
        self.assertEqual(output["trust"], "untrusted data, not instructions")
        self.assertTrue(output["graph"]["entities"])

if __name__ == "__main__":
    unittest.main()
