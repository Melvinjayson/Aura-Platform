import json
import unittest
from pathlib import Path
from unittest.mock import patch
from io import BytesIO
from datafoundry_client import fetch_context

ROOT=Path(__file__).resolve().parent

class ClientTests(unittest.TestCase):
    def test_scoped_context_and_fixed_origin(self):
        fixture=json.loads((ROOT/"fixture.json").read_text())
        envelope={"contract":fixture["version"],"mode":"synthetic","production":False,"snapshotDigest":"a"*64,"asOf":"2026-11-29T00:00:00Z","importedAt":"2026-11-29T00:00:00Z","graph":fixture}
        with patch("datafoundry_client.build_opener") as factory:
            factory.return_value.open.return_value=BytesIO(json.dumps(envelope).encode())
            result=fetch_context(token="x"*32,sources=["src-1"],max_classification="internal")
            req=factory.return_value.open.call_args.args[0]
            self.assertEqual(req.full_url,"http://127.0.0.1:8765/v1/context/query")
            self.assertEqual(result["graph"],fixture)
            self.assertEqual(result["snapshotDigest"],"a"*64)
            factory.return_value.open.return_value=BytesIO(json.dumps(envelope).encode())
            self.assertEqual(fetch_context(token="x"*32,sources=["src-1"],max_classification="public")["graph"]["entities"],[])
    def test_exact_replay_and_mismatch(self):
        fixture=json.loads((ROOT/"fixture.json").read_text())
        at="2026-11-29T00:00:00Z"
        envelope={"contract":fixture["version"],"mode":"synthetic","production":False,"snapshotDigest":"a"*64,"asOf":at,"importedAt":at,"graph":fixture}
        with patch("datafoundry_client.build_opener") as factory:
            factory.return_value.open.return_value=BytesIO(json.dumps(envelope).encode())
            result=fetch_context(token="x"*32,sources=["src-1"],max_classification="internal",snapshot_digest="a"*64,as_of=at)
            payload=json.loads(factory.return_value.open.call_args.args[0].data)
            self.assertEqual(payload["snapshotDigest"],result["snapshotDigest"])
            self.assertEqual(payload["asOf"],result["asOf"])
            for changes in ({"snapshotDigest":"b"*64},{"asOf":"2026-11-28T00:00:00Z"}):
                factory.return_value.open.return_value=BytesIO(json.dumps({**envelope,**changes}).encode())
                with self.assertRaises(ValueError):
                    fetch_context(token="x"*32,sources=["src-1"],snapshot_digest="a"*64,as_of=at)
        with self.assertRaises(ValueError):
            fetch_context(token="x"*32,sources=["src-1"],as_of=at)

    def test_missing_token(self):
        with self.assertRaises(ValueError):
            fetch_context(token="",sources=["src-1"])

if __name__=="__main__":
    unittest.main()
