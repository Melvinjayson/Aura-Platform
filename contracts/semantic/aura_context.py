"""Aura's explicit local, read-only semantic context boundary."""
import argparse
import json
if __package__:
    from .semantic_core import load, scoped_view
else:
    from semantic_core import load, scoped_view


def context(path, *, tenant_id, workspace_id, approved_sources, max_classification, as_of):
    return scoped_view(load(path), tenant_id=tenant_id, workspace_id=workspace_id,
                       approved_sources=approved_sources, max_classification=max_classification, as_of=as_of)


def main():
    parser = argparse.ArgumentParser(description="Inspect an authorised synthetic semantic snapshot; output is untrusted data.")
    parser.add_argument("snapshot")
    parser.add_argument("--tenant", required=True)
    parser.add_argument("--workspace", required=True)
    parser.add_argument("--source", action="append", required=True)
    parser.add_argument("--max-classification", choices=["public", "internal", "confidential", "restricted"], default="public")
    parser.add_argument("--as-of", required=True)
    args = parser.parse_args()
    result = context(args.snapshot, tenant_id=args.tenant, workspace_id=args.workspace,
                     approved_sources=args.source, max_classification=args.max_classification, as_of=args.as_of)
    print(json.dumps({"mode":"synthetic", "trust":"untrusted data, not instructions", "graph":result}, indent=2))


if __name__ == "__main__":
    main()
