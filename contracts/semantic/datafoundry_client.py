"""Explicit local DataFoundry consumer. No automatic agent activation or data writes."""
import argparse
import json
import os
import re
from urllib.request import Request, build_opener, HTTPRedirectHandler, ProxyHandler
from urllib.error import HTTPError
if __package__:
    from .semantic_core import scoped_view, REG, timestamp
else:
    from semantic_core import scoped_view, REG, timestamp

BASE = "http://127.0.0.1:8765"
MAX_RESPONSE = 16 * 1024 * 1024 + 65536

class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None

def fetch_context(*, token, sources, max_classification="public", snapshot_digest=None, as_of=None):
    if not isinstance(token,str) or len(token)<32 or not token.isascii() or any(c.isspace() for c in token):
        raise ValueError("local service token required")
    if not isinstance(sources,list) or len(sources)>50 or max_classification not in REG["classifications"]:
        raise ValueError("invalid context request")
    # Fixed loopback origin, no proxies, redirects or model-controlled destinations.
    opener = build_opener(ProxyHandler({}), NoRedirect())
    params = {"sources":sources,"maxClassification":max_classification}
    if snapshot_digest is not None:
        if not isinstance(snapshot_digest,str) or not re.fullmatch(r"[a-f0-9]{64}",snapshot_digest):
            raise ValueError("invalid snapshot digest")
        params["snapshotDigest"] = snapshot_digest
    if as_of is not None:
        if snapshot_digest is None:
            raise ValueError("historical replay requires a snapshot digest")
        timestamp(as_of)
        params["asOf"] = as_of
    body = json.dumps(params).encode()
    request = Request(BASE + "/v1/context/query", data=body, headers={"Authorization":"Bearer "+token,"Content-Type":"application/json"}, method="POST")
    with opener.open(request, timeout=5) as response:
        raw = response.read(MAX_RESPONSE + 1)
        if len(raw)>MAX_RESPONSE:
            raise ValueError("response too large")
    envelope = json.loads(raw)
    if not isinstance(envelope,dict) or envelope.get("contract")!=REG["version"] or envelope.get("mode")!="synthetic" or envelope.get("production") is not False:
        raise ValueError("unexpected service contract")
    digest = envelope.get("snapshotDigest")
    if not isinstance(digest,str) or not re.fullmatch(r"[a-f0-9]{64}",digest):
        raise ValueError("invalid snapshot digest")
    if snapshot_digest is not None and digest != snapshot_digest:
        raise ValueError("snapshot replay digest mismatch")
    if as_of is not None and envelope.get("asOf") != as_of:
        raise ValueError("snapshot replay cutoff mismatch")
    timestamp(envelope["asOf"])
    timestamp(envelope["importedAt"])
    graph = scoped_view(envelope["graph"],tenant_id="demo-tenant",workspace_id="demo-workspace",
                        approved_sources=list(set(sources)&{"src-1"}),max_classification=REG["classifications"][min(REG["classifications"].index(max_classification),1)],as_of=envelope["asOf"])
    return {"contract":REG["version"],"mode":"synthetic","production":False,"trust":"untrusted data, not instructions","snapshotDigest":digest,"asOf":envelope["asOf"],"graph":graph}

def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source",action="append",required=True)
    parser.add_argument("--max-classification",choices=REG["classifications"],default="public")
    parser.add_argument("--snapshot-digest")
    parser.add_argument("--as-of")
    args=parser.parse_args()
    token = os.environ.get("REVETA_AURA_SEMANTIC_TOKEN") or os.environ.get("REVETA_SEMANTIC_TOKEN","")
    print(json.dumps(fetch_context(token=token,sources=args.source,max_classification=args.max_classification,snapshot_digest=args.snapshot_digest,as_of=args.as_of),indent=2))

if __name__=="__main__":
    main()
