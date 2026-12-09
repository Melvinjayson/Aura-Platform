"""venus.evidence.v1 parity: the Python producer against the shared golden record.

`plugins/venus-evidence/evidence.py` owns the schema; `@aura/domain` must emit the same record.
Both runtimes build the same run from the same events and compare against
`packages/contracts/evidence/venus-evidence.v1.json`, so a change on either side that the other did
not make fails that runtime's own suite instead of creating a second semantic authority.

The TypeScript twin is `packages/domain/tests/venus-evidence-parity.test.ts`.
"""

import importlib.util
import json
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
PLUGIN_DIR = REPO_ROOT / "plugins" / "venus-evidence"
GOLDEN_RECORD = REPO_ROOT / "packages" / "contracts" / "evidence" / "venus-evidence.v1.json"
RECORD_ID = "0123456789abcdef0123456789abcdef"
STARTED = 1767225600.0  # 2026-01-01T00:00:00Z
ENDED = 1767225601.2  # 2026-01-01T00:00:01.200Z
RECORDED_AT = "2026-01-01T00:00:01.200Z"


def _evidence():
    """Load the pure producer without importing the plugin package (no hooks, no storage)."""
    spec = importlib.util.spec_from_file_location("venus_evidence_parity", PLUGIN_DIR / "evidence.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _build(ev) -> dict:
    run = ev.RunAccumulator("sess-parity-1", now=STARTED, record_id=RECORD_ID)
    run.add_api_success(
        model="claude-opus-4-8",
        provider="anthropic",
        base_url="https://api.anthropic.com",
        api_duration=0.25,
        platform="cli",
        usage={
            "input_tokens": 1000,
            "output_tokens": 200,
            "cache_read_tokens": 300,
            "cache_write_tokens": 0,
            "reasoning_tokens": 0,
            "cost_usd": "0.0123",
        },
    )
    run.add_api_error(api_duration=0.5, retryable=True)
    run.add_tool(tool_name="read_file", status="ok", result='{"content": "x"}', duration_ms=12)
    run.add_approval(kind="approval", outcome="deny", wait_ms=250)
    run.add_tool(
        tool_name="terminal",
        status="error",
        result=json.dumps({"status": "blocked", "user_summary": "You denied it"}),
        duration_ms=40,
    )
    run.add_route_suggestion(
        ev.route_suggestion("tool", 0.72, "heuristic", at="2026-01-01T00:00:01.000Z")
    )
    return run.finalize(
        completed=True,
        turn_exit_reason="completed",
        task_id="task-1",
        turn_id="turn-1",
        value_inputs={
            "baseline_minutes": "60",
            "human_review_minutes": "10",
            "delivery_cost": "12.50",
            "comparison_method": "manual",
        },
        estimator=lambda *args: (None, "unknown", "none"),
        now=ENDED,
        recorded_at=RECORDED_AT,
    )


def test_python_producer_matches_the_shared_golden_record():
    golden = json.loads(GOLDEN_RECORD.read_text(encoding="utf-8"))
    record = _build(_evidence())
    assert record == golden


def test_record_counts_unattributed_inputs_in_the_persisted_buffer():
    ev = _evidence()
    run = ev.RunAccumulator("sess-parity-attribution", now=STARTED, record_id=RECORD_ID)
    record = run.finalize(completed=True, unattributed_events=2, now=ENDED, recorded_at=RECORDED_AT)
    assert record["buffer"]["unattributed_events"] == 2
