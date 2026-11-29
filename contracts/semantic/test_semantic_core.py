import copy
import json
import unittest
from pathlib import Path
from semantic_core import load, validate, scoped_view

ROOT = Path(__file__).resolve().parent

class SemanticTests(unittest.TestCase):
    def setUp(self):
        self.data = load(ROOT / "fixture.json")

    def view(self, **changes):
        scope = dict(tenant_id="demo-tenant", workspace_id="demo-workspace", approved_sources=["src-1"], max_classification="internal", as_of="2026-11-29T00:00:00Z")
        scope.update(changes)
        return scoped_view(self.data, **scope)

    def test_round_trip(self):
        self.assertEqual(self.view(), self.data)

    def test_scope_mismatch(self):
        with self.assertRaises(ValueError):
            self.view(workspace_id="other")

    def test_denied_and_future(self):
        for scope in ({"approved_sources":[]}, {"max_classification":"public"}, {"as_of":"2026-10-01T00:00:00Z"}):
            self.assertEqual(self.view(**scope)["entities"], [])

    def test_duplicate_and_dangling(self):
        for mutate in (lambda d: d["entities"].append(d["entities"][0]), lambda d: d["relationships"][0].update(to="missing")):
            d = copy.deepcopy(self.data)
            mutate(d)
            with self.assertRaises(ValueError):
                validate(d)

    def test_hidden_lineage(self):
        self.data["relationships"][3]["classification"] = "restricted"
        result = self.view()
        self.assertNotIn("artifact-1", {e["id"] for e in result["entities"]})

    def test_no_derivation_from_exploratory(self):
        self.data["entities"][4]["licence"] = "L-01"
        with self.assertRaises(ValueError):
            validate(self.data)

    def test_no_non_synthetic_data(self):
        self.data["mode"] = "live"
        with self.assertRaises(ValueError):
            validate(self.data)

    def test_bad_time_and_cycle(self):
        d = copy.deepcopy(self.data)
        d["entities"][0]["recordedAt"] = "2026-02-31T00:00:00Z"
        with self.assertRaises(ValueError):
            validate(d)
        d = copy.deepcopy(self.data)
        d["relationships"].append(dict(d["relationships"][3], id="cycle", **{"from":"insight-1","to":"artifact-1"}))
        with self.assertRaises(ValueError):
            validate(d)

if __name__ == "__main__":
    unittest.main()
