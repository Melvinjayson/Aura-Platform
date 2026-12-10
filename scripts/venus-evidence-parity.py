#!/usr/bin/env python3
"""Cross-runtime parity check for ``venus.evidence.v1``.

``plugins/venus-evidence/evidence.py`` owns the record schema. This script builds one run with
exactly the same events the TypeScript producer uses in
``packages/domain/tests/venus-evidence-parity.test.ts`` and compares the result with the shared
golden record in ``packages/contracts/evidence/venus-evidence.v1.json``.

Stdlib only, so it runs anywhere Python does without the Hermes test environment:

    python3 scripts/venus-evidence-parity.py

Exit 0 means the two producers still agree. Exit 1 prints a per-field diff of the drift.
"""

from __future__ import annotations

import importlib.util
import json
import sys
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parents[1]
PLUGIN_DIR = REPO_ROOT / "plugins" / "venus-evidence"
GOLDEN_RECORD = REPO_ROOT / "packages" / "contracts" / "evidence" / "venus-evidence.v1.json"
RECORD_ID = "0123456789abcdef0123456789abcdef"
STARTED = 1767225600.0  # 2026-01-01T00:00:00Z
ENDED = 1767225601.2  # 2026-01-01T00:00:01.200Z
RECORDED_AT = "2026-01-01T00:00:01.200Z"


def load_evidence():
    """Load the pure producer by path: no plugin package import, no hooks, no storage."""
    spec = importlib.util.spec_from_file_location("venus_evidence_parity", PLUGIN_DIR / "evidence.py")
    module = importlib.util.module_from_spec(spec)
    # The module must exist in `sys.modules` while it executes: evidence.py uses
    # `from __future__ import annotations` plus `@dataclass`, and dataclasses resolves those string
    # annotations through `sys.modules[cls.__module__]`. Without this, Python 3.14 raises
    # AttributeError on None.__dict__ while decorating the first dataclass.
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


def build_record(ev) -> dict:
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


def diff(actual: Any, expected: Any, path: str = "") -> list[str]:
    """Field paths that differ, so a drift names the exact claim that changed."""
    if isinstance(actual, dict) and isinstance(expected, dict):
        paths: list[str] = []
        for key in sorted(set(actual) | set(expected)):
            where = f"{path}.{key}" if path else key
            if key not in actual:
                paths.append(f"{where}: missing (golden has {expected[key]!r})")
            elif key not in expected:
                paths.append(f"{where}: unexpected ({actual[key]!r})")
            else:
                paths.extend(diff(actual[key], expected[key], where))
        return paths
    if isinstance(actual, list) and isinstance(expected, list) and len(actual) == len(expected):
        paths = []
        for index, (a, e) in enumerate(zip(actual, expected)):
            paths.extend(diff(a, e, f"{path}[{index}]"))
        return paths
    return [] if actual == expected else [f"{path}: {actual!r} != {expected!r}"]


def main() -> int:
    golden = json.loads(GOLDEN_RECORD.read_text(encoding="utf-8"))
    record = build_record(load_evidence())
    mismatches = diff(record, golden)
    summary = {
        "ok": not mismatches,
        "schema": record.get("schema"),
        "record_id": record.get("record_id"),
        "fixture": str(GOLDEN_RECORD.relative_to(REPO_ROOT)),
        "mismatches": mismatches,
    }
    print(json.dumps(summary, indent=2))
    return 0 if not mismatches else 1


if __name__ == "__main__":
    sys.exit(main())
