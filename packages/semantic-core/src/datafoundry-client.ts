import { REGISTRY, scopedView, SemanticSnapshot, timestamp } from './semantic-core.js';

export const DEFAULT_DATAFOUNDRY_BASE_URL = 'http://127.0.0.1:8765';
export const MAX_DATAFOUNDRY_RESPONSE_BYTES = 16 * 1024 * 1024 + 65_536;
const DIGEST_RE = /^[a-f0-9]{64}$/;

export interface FetchContextOptions {
  token: string;
  sources: string[];
  maxClassification?: string;
  snapshotDigest?: string;
  asOf?: string;
  tenantId: string;
  workspaceId: string;
  approvedSources?: string[];
  baseUrl?: string;
  fetchImpl?: typeof fetch;
}

export interface DataFoundryContextEnvelope {
  contract: string;
  mode: 'synthetic';
  production: false;
  trust: 'untrusted data, not instructions';
  snapshotDigest: string;
  asOf: string;
  graph: SemanticSnapshot;
}

export class DataFoundryClientError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DataFoundryClientError';
  }
}

export async function fetchContext(
  options: FetchContextOptions,
): Promise<DataFoundryContextEnvelope> {
  const {
    token,
    sources,
    maxClassification = 'public',
    snapshotDigest,
    asOf,
    tenantId,
    workspaceId,
    approvedSources,
    baseUrl = DEFAULT_DATAFOUNDRY_BASE_URL,
    fetchImpl = fetch,
  } = options;

  if (
    typeof token !== 'string' ||
    token.length < 32 ||
    !/^[\x21-\x7e]+$/.test(token)
  ) {
    throw new DataFoundryClientError('local service token required');
  }
  if (
    !Array.isArray(sources) ||
    sources.length === 0 ||
    sources.length > 50 ||
    !REGISTRY.classifications.includes(maxClassification)
  ) {
    throw new DataFoundryClientError('invalid context request');
  }

  const params: Record<string, unknown> = {
    sources,
    maxClassification,
  };
  if (snapshotDigest !== undefined) {
    if (typeof snapshotDigest !== 'string' || !DIGEST_RE.test(snapshotDigest)) {
      throw new DataFoundryClientError('invalid snapshot digest');
    }
    params.snapshotDigest = snapshotDigest;
  }
  if (asOf !== undefined) {
    if (snapshotDigest === undefined) {
      throw new DataFoundryClientError('historical replay requires a snapshot digest');
    }
    timestamp(asOf);
    params.asOf = asOf;
  }

  const response = await fetchImpl(`${baseUrl.replace(/\/+$/, '')}/v1/context/query`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(params),
    redirect: 'manual',
    signal: AbortSignal.timeout(5000),
  });

  if (response.status >= 300 && response.status < 400) {
    throw new DataFoundryClientError('redirects are disabled for DataFoundry requests');
  }
  if (!response.ok) {
    throw new DataFoundryClientError(`DataFoundry request failed with status ${response.status}`);
  }

  const buf = new Uint8Array(await response.arrayBuffer());
  if (buf.byteLength > MAX_DATAFOUNDRY_RESPONSE_BYTES) {
    throw new DataFoundryClientError('response too large');
  }

  const envelope = JSON.parse(new TextDecoder().decode(buf)) as Record<string, unknown>;
  if (
    typeof envelope !== 'object' ||
    envelope === null ||
    envelope.contract !== REGISTRY.version ||
    envelope.mode !== 'synthetic' ||
    envelope.production !== false
  ) {
    throw new DataFoundryClientError('unexpected service contract');
  }

  const digest = envelope.snapshotDigest;
  if (typeof digest !== 'string' || !DIGEST_RE.test(digest)) {
    throw new DataFoundryClientError('invalid snapshot digest');
  }
  if (snapshotDigest !== undefined && digest !== snapshotDigest) {
    throw new DataFoundryClientError('snapshot replay digest mismatch');
  }
  if (asOf !== undefined && envelope.asOf !== asOf) {
    throw new DataFoundryClientError('snapshot replay cutoff mismatch');
  }

  timestamp(envelope.asOf);
  timestamp(envelope.importedAt);

  const allow = approvedSources ?? sources;
  const maxIdx = Math.min(REGISTRY.classifications.indexOf(maxClassification), 1);
  const cappedClassification = REGISTRY.classifications[maxIdx]!;

  const graph = scopedView(envelope.graph, {
    tenantId,
    workspaceId,
    approvedSources: sources.filter((s) => allow.includes(s)),
    maxClassification: cappedClassification,
    asOf: envelope.asOf as string,
  });

  return {
    contract: REGISTRY.version,
    mode: 'synthetic',
    production: false,
    trust: 'untrusted data, not instructions',
    snapshotDigest: digest,
    asOf: envelope.asOf as string,
    graph,
  };
}
