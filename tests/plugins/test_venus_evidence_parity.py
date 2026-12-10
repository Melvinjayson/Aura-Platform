"""venus.evidence.v1 parity: the Python producer against the shared golden record.

`plugins/venus-evidence/evidence.py` owns the schema; `@aura/domain` must emit the same record.
The scenario lives in `scripts/venus-evidence-parity.py` so CI can run it with a bare Python
(stdlib only, no Hermes test environment), and this test keeps it in the normal Python lane.

The TypeScript twin is `packages/domain/tests/venus-evidence-parity.test.ts`.
"""

import importlib.util
import json
import subprocess
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
PLUGIN_DIR = REPO_ROOT / "plugins" / "venus-evidence"
PARITY_SCRIPT = REPO_ROOT / "scripts" / "venus-evidence-parity.py"
RECORD_ID = "0123456789abcdef0123456789abcdef"
STARTED = 1767225600.0
ENDED = 1767225601.2
RECORDED_AT = "2026-01-01T00:00:01.200Z"


def test_python_producer_matches_the_shared_golden_record():
    completed = subprocess.run(
        [sys.executable, str(PARITY_SCRIPT)],
        capture_output=True,
        text=True,
        check=False,
    )
    summary = json.loads(completed.stdout)
    assert completed.returncode == 0, summary
    assert summary["ok"] is True
    assert summary["schema"] == "venus.evidence.v1"


def test_record_counts_unattributed_inputs_in_the_persisted_buffer():
    spec = importlib.util.spec_from_file_location("venus_evidence_parity_buffer", PLUGIN_DIR / "evidence.py")
    ev = importlib.util.module_from_spec(spec)
    # dataclasses resolves `from __future__ import annotations` strings via sys.modules, so the
    # module has to be registered while it executes.
    sys.modules[spec.name] = ev
    spec.loader.exec_module(ev)
    run = ev.RunAccumulator("sess-parity-attribution", now=STARTED, record_id=RECORD_ID)
    record = run.finalize(completed=True, unattributed_events=2, now=ENDED, recorded_at=RECORDED_AT)
    assert record["buffer"]["unattributed_events"] == 2
