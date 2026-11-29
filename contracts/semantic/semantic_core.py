"""Synthetic, read-only semantic snapshot reference runtime. No network or writes."""
import copy
import json
import re
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent
REG = json.loads((ROOT / "registry.json").read_text(encoding="utf-8"))
KEY = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}")
BASE = {"id", "sourceIds", "classification", "observedAt", "recordedAt"}
ENTITY = BASE | {"type", "label", "content", "status", "licence", "frame"}
EDGE = BASE | {"type", "from", "to"}


def check(ok, message):
    if not ok:
        raise ValueError(message)


def timestamp(value):
    check(isinstance(value, str) and re.fullmatch(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z", value), "invalid UTC timestamp")
    return datetime.strptime(value, "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc)


def key(value):
    return isinstance(value, str) and KEY.fullmatch(value) is not None


def shape(obj, fields):
    check(isinstance(obj, dict) and set(obj) == fields, "invalid object fields")


def bounded(value, low, high):
    return isinstance(value, str) and low <= len(value) <= high


def base(obj, fields):
    shape(obj, fields)
    check(key(obj["id"]), "invalid id")
    sources = obj["sourceIds"]
    check(isinstance(sources, list) and 1 <= len(sources) <= 50 and all(map(key, sources)) and len(set(sources)) == len(sources), "invalid sourceIds")
    check(obj["classification"] in REG["classifications"], "invalid classification")
    check(timestamp(obj["observedAt"]) <= timestamp(obj["recordedAt"]), "observation after recording")


def validate(snapshot):
    shape(snapshot, {"version", "mode", "tenantId", "workspaceId", "entities", "relationships"})
    check(snapshot["version"] == REG["version"] and snapshot["mode"] == "synthetic", "unsupported contract or non-synthetic snapshot")
    check(key(snapshot["tenantId"]) and key(snapshot["workspaceId"]), "invalid scope")
    entities, relationships = snapshot["entities"], snapshot["relationships"]
    check(isinstance(entities, list) and len(entities) <= 10000 and isinstance(relationships, list) and len(relationships) <= 30000, "invalid snapshot size")
    by = {}
    for e in entities:
        base(e, ENTITY)
        check(e["id"] not in by and e["type"] in REG["entityTypes"], "duplicate id or unknown entity")
        check(bounded(e["label"], 1, 240) and bounded(e["content"], 0, 12000) and bounded(e["frame"], 1, 240), "invalid entity text")
        check(e["status"] in REG["epistemicStatuses"] and e["licence"] in REG["licences"], "invalid epistemic status or licence")
        by[e["id"]] = e
    ids = set(by)
    parents = {}
    rank = REG["classifications"].index
    for r in relationships:
        base(r, EDGE)
        check(r["id"] not in ids and key(r["from"]) and key(r["to"]) and r["from"] in by and r["to"] in by, "duplicate or dangling relationship")
        ids.add(r["id"])
        a, b = by[r["from"]], by[r["to"]]
        allowed = REG["relations"].get(r["type"])
        check(allowed is not None and ("*" in allowed[0] or a["type"] in allowed[0]) and ("*" in allowed[1] or b["type"] in allowed[1]), "invalid relationship types")
        if r["type"] == "DERIVES_FROM":
            check(b["licence"] not in {"L-01", "L-04"} and a["licence"] == b["licence"] and a["frame"] == b["frame"] and rank(a["classification"]) >= rank(b["classification"]), "invalid lineage policy")
            parents.setdefault(a["id"], []).append(b["id"])
    for obj in entities + relationships:
        check(all(s in by and by[s]["type"] == "Source" for s in obj["sourceIds"]), "missing provenance source")
    for e in entities:
        if e["type"] == "Source":
            check(e["sourceIds"] == [e["id"]], "source must reference itself")
    # Iterative topological traversal: no recursion or cyclic lineage.
    pending = {i: len(parents.get(i, [])) for i in by}
    children = {}
    for child, ps in parents.items():
        for p in ps:
            children.setdefault(p, []).append(child)
    ready = [i for i, count in pending.items() if count == 0]
    origin = {}
    processed = 0
    while ready:
        i = ready.pop()
        processed += 1
        origin[i] = by[i]["type"] == "Insight" or any(origin[p] for p in parents.get(i, []))
        if by[i]["type"] in {"Artifact", "Derivative"}:
            check(origin[i], "artifact or derivative lacks originating insight")
        for child in children.get(i, []):
            pending[child] -= 1
            if pending[child] == 0:
                ready.append(child)
    check(processed == len(by), "cyclic lineage")
    return copy.deepcopy(snapshot)


def load(path):
    with Path(path).open("rb") as stream:
        raw = stream.read(16 * 1024 * 1024 + 1)
    check(len(raw) <= 16 * 1024 * 1024, "snapshot exceeds 16 MiB")
    return validate(json.loads(raw))


def scoped_view(snapshot, *, tenant_id, workspace_id, approved_sources, max_classification, as_of):
    """Scope comes from a trusted caller, never from model-generated arguments."""
    data = validate(snapshot)
    check((tenant_id, workspace_id) == (data["tenantId"], data["workspaceId"]), "scope mismatch")
    check(max_classification in REG["classifications"], "invalid classification cap")
    check(isinstance(approved_sources, (list, tuple, set)) and all(map(key, approved_sources)), "invalid approved sources")
    cut = timestamp(as_of)
    rank = REG["classifications"].index
    def allowed(obj):
        return rank(obj["classification"]) <= rank(max_classification) and timestamp(obj["recordedAt"]) <= cut
    sources = {e["id"] for e in data["entities"] if e["type"] == "Source" and e["id"] in approved_sources and allowed(e)}
    entities = {e["id"]: e for e in data["entities"] if allowed(e) and set(e["sourceIds"]) <= sources}
    def edge_visible(r):
        return allowed(r) and set(r["sourceIds"]) <= sources and r["from"] in entities and r["to"] in entities
    # A hidden lineage ancestor or edge hides its derivatives, not merely the edge.
    lineage = [r for r in data["relationships"] if r["type"] == "DERIVES_FROM"]
    changed = True
    while changed:
        changed = False
        for r in lineage:
            if r["from"] in entities and not edge_visible(r):
                del entities[r["from"]]
                changed = True
    data["entities"] = list(entities.values())
    data["relationships"] = [r for r in data["relationships"] if edge_visible(r)]
    return data
