'use client';

import { useEffect, useState } from 'react';
import type { AgentStreamEvent, RuntimeEngineId } from '@aura/contracts';

const API_BASE = process.env.NEXT_PUBLIC_AURA_API_URL ?? 'http://localhost:4000';
const TOKEN_KEY = 'aura.session.token';

interface Session {
  token: string;
  scope: { tenantId: string; workspaceId: string; userId: string; role: string };
  user: { id: string; email: string; displayName: string };
}

interface EvidenceRun {
  record_id: string;
}

interface Assessment {
  grade: string;
  timeSavedMinutes?: { value: number; unit?: string };
}

interface FinanceFigure {
  id: string;
  label: string;
  valueMinor: number;
  currency: string;
  sourceRowRefs: string[];
}

interface FinanceBriefRecord {
  schema: string;
  brief_id: string;
  tenant_id: string;
  workspace_id: string;
  fingerprint: string;
  calculation_version: string;
  created_by: string;
  created_at: string;
  source: {
    ledger_sha256: string;
    bank_sha256: string;
    ledger_rows: number;
    bank_rows: number;
    currency: string;
  };
  brief: {
    title: string;
    period: string;
    currency: string;
    figures: FinanceFigure[];
    sourceRowRefs: string[];
  };
  reconciliation: {
    matched: Array<{ ledgerId: string; bankId: string; dateDeltaDays: number; exact: boolean }>;
    unmatchedLedger: Array<{ id: string; amountMinor: number }>;
    unmatchedBank: Array<{ id: string; amountMinor: number }>;
    exceptions: Array<{ code: string; rowIds: string[]; detail: string }>;
    summary: { matchedCount: number; matchedAmountMinor: number; baseCurrency: string };
  };
}

interface FinanceApproval {
  approval_id: string;
  sequence: number;
  decision: 'approved' | 'rejected' | 'needs_more';
  actor: string;
  note: string;
  recorded_at: string;
  chain_digest: string;
}

interface FinanceDetail {
  brief: FinanceBriefRecord;
  approvals: FinanceApproval[];
  chain: { valid: boolean; reasons: string[] };
}

const SAMPLE_LEDGER = `id,date,description,amount
L1,2026-01-01,Rent,-1000.00
L2,2026-01-05,Client payment,500.00
L3,2026-01-09,Unmatched invoice,25.00`;

const SAMPLE_BANK = `id,date,description,amount
B1,2026-01-02,Rent direct debit,-1000.00
B2,2026-01-04,Transfer in,500.00
B3,2026-01-20,Bank fee,9.99`;

const MINOR_UNITS: Record<string, number> = { EUR: 2, GBP: 2, USD: 2, NGN: 2, JPY: 0 };

function money(valueMinor: number, currency: string): string {
  const divisor = 10 ** (MINOR_UNITS[currency] ?? 2);
  try {
    return new Intl.NumberFormat('en-GB', { style: 'currency', currency }).format(
      valueMinor / divisor,
    );
  } catch {
    return `${(valueMinor / divisor).toFixed(MINOR_UNITS[currency] ?? 2)} ${currency}`;
  }
}

function parseSseEvents(text: string): AgentStreamEvent[] {
  return text
    .split('\n\n')
    .map((block) => block.trim())
    .filter((block) => block.startsWith('data: '))
    .map((block) => JSON.parse(block.slice(6)) as AgentStreamEvent);
}

async function errorText(res: Response): Promise<string> {
  const text = await res.text();
  try {
    const body = JSON.parse(text) as { message?: string | string[] };
    return Array.isArray(body.message) ? body.message.join(', ') : (body.message ?? text);
  } catch {
    return text;
  }
}

export default function AuraWorkspacePage() {
  const [authReady, setAuthReady] = useState(false);
  const [authMode, setAuthMode] = useState<'session' | 'token' | 'header'>('session');
  const [registrationEnabled, setRegistrationEnabled] = useState(false);
  const [session, setSession] = useState<Session | null>(null);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [registering, setRegistering] = useState(false);
  const [authError, setAuthError] = useState('');

  const [tenantId, setTenantId] = useState('demo-tenant');
  const [workspaceId, setWorkspaceId] = useState('demo-workspace');
  const [apiToken, setApiToken] = useState('');
  const [engine, setEngine] = useState<RuntimeEngineId>('mastra');
  const [threadId, setThreadId] = useState<string | null>(null);
  const [prompt, setPrompt] = useState('');
  const [messages, setMessages] = useState<Array<{ role: string; content: string }>>([]);
  const [streaming, setStreaming] = useState(false);

  const [runs, setRuns] = useState<EvidenceRun[]>([]);
  const [selectedRunId, setSelectedRunId] = useState('');
  const [assessment, setAssessment] = useState<Assessment | null>(null);
  const [baselineMinutes, setBaselineMinutes] = useState('40');
  const [humanReviewMinutes, setHumanReviewMinutes] = useState('10');
  const [signoffNote, setSignoffNote] = useState('Reviewed against source rows');
  const [evidenceStatus, setEvidenceStatus] = useState('');

  const [ledgerCsv, setLedgerCsv] = useState(SAMPLE_LEDGER);
  const [bankCsv, setBankCsv] = useState(SAMPLE_BANK);
  const [openingBalance, setOpeningBalance] = useState('1000.00');
  const [brief, setBrief] = useState<FinanceBriefRecord | null>(null);
  const [briefs, setBriefs] = useState<FinanceBriefRecord[]>([]);
  const [approvals, setApprovals] = useState<FinanceApproval[]>([]);
  const [chainValid, setChainValid] = useState<boolean | null>(null);
  const [financeStatus, setFinanceStatus] = useState('');

  useEffect(() => {
    void (async () => {
      try {
        const status = (await (await fetch(`${API_BASE}/v1/auth/status`)).json()) as {
          authMode: 'session' | 'token' | 'header';
          registrationEnabled: boolean;
        };
        setAuthMode(status.authMode);
        setRegistrationEnabled(status.registrationEnabled);

        if (status.authMode === 'session') {
          const stored = window.localStorage.getItem(TOKEN_KEY);
          if (stored) {
            const me = await fetch(`${API_BASE}/v1/auth/me`, {
              headers: { authorization: `Bearer ${stored}` },
            });
            if (me.ok) {
              const body = (await me.json()) as {
                user: Session['user'];
                scope: Session['scope'];
              };
              setSession({ token: stored, user: body.user, scope: body.scope });
            } else {
              window.localStorage.removeItem(TOKEN_KEY);
            }
          }
        }
      } catch {
        setAuthError('API is not reachable');
      } finally {
        setAuthReady(true);
      }
    })();
  }, []);

  const headers: Record<string, string> = session
    ? { 'Content-Type': 'application/json', authorization: `Bearer ${session.token}` }
    : {
        'Content-Type': 'application/json',
        'x-aura-tenant-id': tenantId,
        'x-aura-workspace-id': workspaceId,
        'x-aura-user-id': 'preview-user',
        ...(apiToken.trim() ? { authorization: `Bearer ${apiToken.trim()}` } : {}),
      };

  async function submitAuth(e: React.FormEvent) {
    e.preventDefault();
    setAuthError('');
    const path = registering ? 'register' : 'login';
    const res = await fetch(`${API_BASE}/v1/auth/${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email,
        password,
        ...(registering ? { displayName } : {}),
      }),
    });
    if (!res.ok) {
      setAuthError(await errorText(res));
      return;
    }
    const body = (await res.json()) as Session;
    window.localStorage.setItem(TOKEN_KEY, body.token);
    setSession({ token: body.token, scope: body.scope, user: body.user });
    setPassword('');
  }

  function logout() {
    window.localStorage.removeItem(TOKEN_KEY);
    setSession(null);
    setThreadId(null);
    setMessages([]);
    setRuns([]);
    setBrief(null);
    setBriefs([]);
    setApprovals([]);
  }

  function resetConversation(): void {
    setThreadId(null);
    setMessages([]);
    setRuns([]);
    setAssessment(null);
  }

  async function ensureThread(): Promise<string> {
    if (threadId) return threadId;
    const res = await fetch(`${API_BASE}/v1/threads`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ title: 'Aura Web Session' }),
    });
    if (!res.ok) throw new Error(await errorText(res));
    const data = (await res.json()) as { id: string };
    setThreadId(data.id);
    return data.id;
  }

  async function sendMessage(e: React.FormEvent) {
    e.preventDefault();
    if (!prompt.trim() || streaming) return;
    const currentPrompt = prompt.trim();
    setPrompt('');
    setMessages((prev) => [...prev, { role: 'user', content: currentPrompt }]);
    setStreaming(true);

    try {
      const tid = await ensureThread();
      const res = await fetch(`${API_BASE}/v1/threads/${tid}/messages/stream`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ prompt: currentPrompt, tier: 'test', engine }),
      });
      if (!res.ok) throw new Error(await errorText(res));

      const reader = res.body?.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let assistantText = '';
      setMessages((prev) => [...prev, { role: 'assistant', content: '' }]);

      while (reader) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        // SSE frames are separated by a blank line; a frame can straddle two chunks.
        let boundary = buffer.indexOf('\n\n');
        while (boundary >= 0) {
          const frame = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          for (const evt of parseSseEvents(frame)) {
            if (evt.type === 'text_delta') {
              assistantText += evt.delta;
            } else if (evt.type === 'error') {
              assistantText += `\n[Error: ${evt.message}]`;
            }
            setMessages((prev) => [
              ...prev.slice(0, -1),
              { role: 'assistant', content: assistantText },
            ]);
          }
          boundary = buffer.indexOf('\n\n');
        }
      }
    } catch (err) {
      setMessages((prev) => [
        ...prev,
        { role: 'error', content: err instanceof Error ? err.message : 'Request failed' },
      ]);
    } finally {
      setStreaming(false);
    }
  }

  async function loadRuns() {
    setEvidenceStatus('Loading…');
    try {
      const res = await fetch(`${API_BASE}/v1/evidence/runs`, { headers });
      if (!res.ok) throw new Error(await errorText(res));
      const data = (await res.json()) as EvidenceRun[];
      setRuns(data);
      setEvidenceStatus(`${data.length} evidence run(s) in this workspace`);
      if (data[0] && !data.some((run) => run.record_id === selectedRunId)) {
        setSelectedRunId(data[0].record_id);
      }
    } catch (err) {
      setEvidenceStatus(err instanceof Error ? err.message : 'Failed to load runs');
    }
  }

  async function loadAssessment(runId: string) {
    setSelectedRunId(runId);
    setAssessment(null);
    try {
      const res = await fetch(`${API_BASE}/v1/foundry/runs/${runId}/assess`, { headers });
      if (!res.ok) throw new Error(await errorText(res));
      setAssessment((await res.json()) as Assessment);
    } catch (err) {
      setEvidenceStatus(err instanceof Error ? err.message : 'Failed to assess run');
    }
  }

  async function amendValue() {
    if (!selectedRunId) return;
    setEvidenceStatus('Recording value amendment…');
    try {
      const res = await fetch(`${API_BASE}/v1/evidence/runs/${selectedRunId}/value`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          baselineMinutes: Number(baselineMinutes),
          humanReviewMinutes: Number(humanReviewMinutes),
          comparisonMethod: 'manual',
        }),
      });
      if (!res.ok) throw new Error(await errorText(res));
      await loadAssessment(selectedRunId);
      setEvidenceStatus('Value amendment recorded (append-only evidence).');
    } catch (err) {
      setEvidenceStatus(err instanceof Error ? err.message : 'Amendment failed');
    }
  }

  async function signOff(verdict: 'accept' | 'reject' | 'needs_more') {
    if (!selectedRunId) return;
    setEvidenceStatus(`Recording ${verdict} sign-off…`);
    try {
      const res = await fetch(`${API_BASE}/v1/foundry/runs/${selectedRunId}/signoff`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ verdict, note: signoffNote }),
      });
      if (!res.ok) throw new Error(await errorText(res));
      const statement = (await res.json()) as { predicate?: { verdict?: string } };
      setEvidenceStatus(`Sign-off recorded: ${statement.predicate?.verdict ?? verdict}`);
    } catch (err) {
      setEvidenceStatus(err instanceof Error ? err.message : 'Sign-off failed');
    }
  }

  async function createBrief() {
    setFinanceStatus('Computing and persisting…');
    try {
      const openingMinor = Math.round(Number(openingBalance) * 100);
      const res = await fetch(`${API_BASE}/v1/finance/briefs`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          baseCurrency: 'EUR',
          ledgerCsv,
          bankCsv,
          title: 'Weekly finance and operations brief',
          period: '2026-01',
          ...(Number.isSafeInteger(openingMinor)
            ? { openingBalanceMinor: openingMinor, monthlyNetFlowsMinor: [-45000, 15000, 20000] }
            : {}),
        }),
      });
      if (!res.ok) throw new Error(await errorText(res));
      const body = (await res.json()) as { created: boolean; brief: FinanceBriefRecord };
      setBrief(body.brief);
      setApprovals([]);
      setChainValid(null);
      await loadBriefs(body.brief.brief_id);
      setFinanceStatus(
        body.created
          ? 'Brief persisted to the evidence ledger.'
          : 'Identical inputs found: returning the already-persisted brief.',
      );
    } catch (err) {
      setFinanceStatus(err instanceof Error ? err.message : 'Brief failed');
    }
  }

  async function loadBriefs(selectId?: string) {
    try {
      const res = await fetch(`${API_BASE}/v1/finance/briefs`, { headers });
      if (!res.ok) throw new Error(await errorText(res));
      const body = (await res.json()) as { briefs: FinanceBriefRecord[] };
      setBriefs(body.briefs);
      const id = selectId ?? brief?.brief_id ?? body.briefs[0]?.brief_id;
      if (id) await openBrief(id);
    } catch (err) {
      setFinanceStatus(err instanceof Error ? err.message : 'Failed to load briefs');
    }
  }

  async function openBrief(briefId: string) {
    const res = await fetch(`${API_BASE}/v1/finance/briefs/${briefId}`, { headers });
    if (!res.ok) {
      setFinanceStatus(await errorText(res));
      return;
    }
    const body = (await res.json()) as FinanceDetail;
    setBrief(body.brief);
    setApprovals(body.approvals);
    setChainValid(body.chain.valid);
  }

  async function recordApproval(decision: FinanceApproval['decision']) {
    if (!brief) return;
    setFinanceStatus(`Recording ${decision}…`);
    try {
      const res = await fetch(`${API_BASE}/v1/finance/briefs/${brief.brief_id}/approvals`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ decision, note: signoffNote }),
      });
      if (!res.ok) throw new Error(await errorText(res));
      const body = (await res.json()) as { approvals: FinanceApproval[]; chain: { valid: boolean } };
      setApprovals(body.approvals);
      setChainValid(body.chain.valid);
      setFinanceStatus(`Approval recorded by the authenticated user.`);
    } catch (err) {
      setFinanceStatus(err instanceof Error ? err.message : 'Approval failed');
    }
  }

  if (!authReady) {
    return <main style={{ padding: '2rem', color: '#e6edf3' }}>Connecting…</main>;
  }

  if (authMode === 'session' && !session) {
    return (
      <main style={{ maxWidth: 460, margin: '6rem auto', padding: '1.5rem', color: '#e6edf3' }}>
        <h1 style={{ fontSize: '1.25rem' }}>Aura Platform · Private preview</h1>
        <p style={{ color: '#8b949e' }}>
          {registrationEnabled
            ? 'Create the first operator account for this deployment.'
            : 'Sign in with your workspace membership.'}
        </p>
        <form onSubmit={submitAuth} style={{ display: 'grid', gap: '0.6rem' }}>
          <input
            aria-label="Email"
            placeholder="you@company.com"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            style={inputStyle}
            autoComplete="username"
          />
          {registering && (
            <input
              aria-label="Display name"
              placeholder="Display name"
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              style={inputStyle}
            />
          )}
          <input
            aria-label="Password"
            placeholder="At least 12 characters"
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            style={inputStyle}
            autoComplete={registering ? 'new-password' : 'current-password'}
          />
          <button type="submit" style={buttonStyle('#238636')}>
            {registering ? 'Create account' : 'Sign in'}
          </button>
          {registrationEnabled && (
            <button
              type="button"
              onClick={() => setRegistering((value) => !value)}
              style={buttonStyle('#30363d')}
            >
              {registering ? 'I already have an account' : 'Create the first account'}
            </button>
          )}
          {authError && <span style={{ color: '#ff7b72' }}>{authError}</span>}
        </form>
      </main>
    );
  }

  return (
    <main style={{ maxWidth: 1080, margin: '0 auto', padding: '1.5rem', color: '#e6edf3' }}>
      <header
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          gap: '0.75rem',
          alignItems: 'center',
          marginBottom: '1.5rem',
        }}
      >
        <h1 style={{ fontSize: '1.25rem', margin: 0, flex: '1 1 auto' }}>
          Aura Platform · Governed Preview
        </h1>
        {session ? (
          <>
            <span style={{ color: '#8b949e', fontSize: '0.8rem' }}>
              {session.user.email} · {session.scope.tenantId}/{session.scope.workspaceId} ·{' '}
              {session.scope.role}
            </span>
            <button type="button" onClick={logout} style={buttonStyle('#30363d')}>
              Sign out
            </button>
          </>
        ) : (
          <>
            <input
              aria-label="Tenant ID"
              value={tenantId}
              onChange={(e) => {
                setTenantId(e.target.value);
                resetConversation();
              }}
              style={inputStyle}
            />
            <input
              aria-label="Workspace ID"
              value={workspaceId}
              onChange={(e) => {
                setWorkspaceId(e.target.value);
                resetConversation();
              }}
              style={inputStyle}
            />
            <input
              aria-label="API token"
              placeholder="AURA_API_TOKEN (if set)"
              type="password"
              value={apiToken}
              onChange={(e) => setApiToken(e.target.value)}
              style={inputStyle}
            />
          </>
        )}
        <select
          aria-label="Orchestration Engine"
          value={engine}
          onChange={(e) => setEngine(e.target.value as RuntimeEngineId)}
          style={inputStyle}
        >
          <option value="mastra">Engine: Mastra (TS)</option>
          <option value="hermes">Engine: Hermes (Bridge)</option>
        </select>
      </header>

      <section style={panelStyle}>
        <h2 style={headingStyle}>Conversation</h2>
        <div style={{ minHeight: 220 }}>
          {messages.length === 0 ? (
            <p style={{ color: '#8b949e' }}>
              Start a governed conversation. Every run records metadata-only Venus Evidence.
            </p>
          ) : (
            messages.map((m, i) => (
              <div key={i} style={{ marginBottom: '0.75rem' }}>
                <strong style={{ color: m.role === 'user' ? '#79c0ff' : m.role === 'error' ? '#ff7b72' : '#7ee787' }}>
                  {m.role}:{' '}
                </strong>
                <span style={{ whiteSpace: 'pre-wrap' }}>{m.content}</span>
              </div>
            ))
          )}
        </div>
        <form onSubmit={sendMessage} style={{ display: 'flex', gap: '0.5rem' }}>
          <input
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            placeholder="Ask Aura..."
            style={{ ...inputStyle, flex: 1 }}
          />
          <button type="submit" disabled={streaming} style={buttonStyle('#238636')}>
            {streaming ? 'Streaming…' : 'Send'}
          </button>
        </form>
      </section>

      <section style={panelStyle}>
        <h2 style={headingStyle}>Finance &amp; operations brief</h2>
        <p style={{ color: '#8b949e', marginTop: 0 }}>
          Deterministic reconciliation, no model in the loop. The brief is written to the evidence
          ledger with source digests, calculation version and figure row references.
        </p>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.75rem' }}>
          <label style={labelStyle}>
            Ledger CSV
            <textarea value={ledgerCsv} onChange={(e) => setLedgerCsv(e.target.value)} rows={6} style={textareaStyle} />
          </label>
          <label style={labelStyle}>
            Bank CSV
            <textarea value={bankCsv} onChange={(e) => setBankCsv(e.target.value)} rows={6} style={textareaStyle} />
          </label>
        </div>
        <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', marginTop: '0.75rem', flexWrap: 'wrap' }}>
          <label style={labelStyle}>
            Opening balance (EUR)
            <input value={openingBalance} onChange={(e) => setOpeningBalance(e.target.value)} style={inputStyle} />
          </label>
          <button type="button" onClick={createBrief} style={buttonStyle('#1f6feb')}>
            Compute &amp; persist brief
          </button>
          <button type="button" onClick={() => void loadBriefs()} style={buttonStyle('#6e40c9')}>
            Load briefs
          </button>
          <span style={{ color: '#8b949e' }}>{financeStatus}</span>
        </div>

        {briefs.length > 0 && (
          <label style={{ ...labelStyle, marginTop: '0.75rem' }}>
            Persisted briefs
            <select
              value={brief?.brief_id ?? ''}
              onChange={(e) => void openBrief(e.target.value)}
              style={inputStyle}
            >
              {briefs.map((item) => (
                <option key={item.brief_id} value={item.brief_id}>
                  {item.brief.period} · {item.brief_id.slice(0, 12)} · {item.created_at}
                </option>
              ))}
            </select>
          </label>
        )}

        {brief && (
          <div style={{ marginTop: '1rem' }}>
            <div style={{ display: 'flex', gap: '1.5rem', flexWrap: 'wrap', marginBottom: '0.75rem' }}>
              <span>Matched: {brief.reconciliation.summary.matchedCount}</span>
              <span>Exceptions: {brief.reconciliation.exceptions.length}</span>
              <span>
                Unmatched ledger: {brief.reconciliation.unmatchedLedger.length} · bank:{' '}
                {brief.reconciliation.unmatchedBank.length}
              </span>
            </div>
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <thead>
                <tr>
                  {['Figure', 'Value', 'Source rows'].map((h) => (
                    <th key={h} style={thStyle}>
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {brief.brief.figures.map((figure) => (
                  <tr key={figure.id}>
                    <td style={tdStyle}>{figure.label}</td>
                    <td style={tdStyle}>{money(figure.valueMinor, figure.currency)}</td>
                    <td style={{ ...tdStyle, color: '#8b949e' }}>
                      {figure.sourceRowRefs.join(', ') || '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {brief.reconciliation.exceptions.length > 0 && (
              <ul style={{ color: '#d29922', marginBottom: 0 }}>
                {brief.reconciliation.exceptions.map((exception, i) => (
                  <li key={i}>
                    {exception.code}: {exception.rowIds.join(', ')} — {exception.detail}
                  </li>
                ))}
              </ul>
            )}

            <div style={{ marginTop: '0.75rem', fontSize: '0.8rem', color: '#8b949e' }}>
              <div>
                brief_id <code>{brief.brief_id}</code>
              </div>
              <div>
                calculation <code>{brief.calculation_version}</code> · ledger{' '}
                <code>{brief.source.ledger_sha256.slice(0, 16)}…</code> · bank{' '}
                <code>{brief.source.bank_sha256.slice(0, 16)}…</code>
              </div>
              <div>
                rows: ledger {brief.source.ledger_rows}, bank {brief.source.bank_rows} · created{' '}
                {brief.created_at}
              </div>
              {chainValid !== null && (
                <div style={{ color: chainValid ? '#7ee787' : '#ff7b72' }}>
                  approval chain {chainValid ? 'verified' : 'INVALID'}
                </div>
              )}
            </div>

            <h3 style={{ fontSize: '0.9rem', marginBottom: '0.4rem' }}>Approval history</h3>
            {approvals.length === 0 ? (
              <p style={{ color: '#8b949e', marginTop: 0 }}>No decision recorded yet.</p>
            ) : (
              <ol style={{ paddingLeft: '1.2rem', fontSize: '0.85rem' }}>
                {approvals.map((approval) => (
                  <li key={approval.approval_id}>
                    <strong>{approval.decision}</strong> by {approval.actor} ·{' '}
                    {approval.recorded_at} · <code>{approval.chain_digest.slice(0, 12)}…</code>
                    {approval.note ? ` — ${approval.note}` : ''}
                  </li>
                ))}
              </ol>
            )}
            <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', marginTop: '0.5rem' }}>
              <button type="button" onClick={() => void recordApproval('approved')} style={buttonStyle('#238636')}>
                Approve brief
              </button>
              <button type="button" onClick={() => void recordApproval('needs_more')} style={buttonStyle('#9e6a03')}>
                Needs more
              </button>
              <button type="button" onClick={() => void recordApproval('rejected')} style={buttonStyle('#da3633')}>
                Reject brief
              </button>
            </div>
          </div>
        )}
      </section>

      <section style={panelStyle}>
        <h2 style={headingStyle}>Evidence &amp; sign-off</h2>
        <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center' }}>
          <button type="button" onClick={loadRuns} style={buttonStyle('#6e40c9')}>
            Load evidence runs
          </button>
          <select
            aria-label="Evidence run"
            value={selectedRunId}
            onChange={(e) => loadAssessment(e.target.value)}
            style={{ ...inputStyle, minWidth: 280 }}
          >
            <option value="">Select a run…</option>
            {runs.map((run) => (
              <option key={run.record_id} value={run.record_id}>
                {run.record_id}
              </option>
            ))}
          </select>
          <span style={{ color: '#8b949e' }}>{evidenceStatus}</span>
        </div>

        {assessment && (
          <p>
            Grade: <strong>{assessment.grade}</strong>
            {assessment.timeSavedMinutes
              ? ` · time saved ${assessment.timeSavedMinutes.value} ${assessment.timeSavedMinutes.unit ?? 'minutes'}`
              : ''}
          </p>
        )}

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: '0.5rem' }}>
          <label style={labelStyle}>
            Baseline minutes
            <input value={baselineMinutes} onChange={(e) => setBaselineMinutes(e.target.value)} style={inputStyle} />
          </label>
          <label style={labelStyle}>
            Human review minutes
            <input value={humanReviewMinutes} onChange={(e) => setHumanReviewMinutes(e.target.value)} style={inputStyle} />
          </label>
          <label style={labelStyle}>
            Sign-off note
            <input value={signoffNote} onChange={(e) => setSignoffNote(e.target.value)} style={inputStyle} />
          </label>
        </div>

        <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', marginTop: '0.75rem' }}>
          <button type="button" onClick={amendValue} disabled={!selectedRunId} style={buttonStyle('#9e6a03')}>
            Amend value
          </button>
          <button type="button" onClick={() => signOff('accept')} disabled={!selectedRunId} style={buttonStyle('#238636')}>
            Accept
          </button>
          <button type="button" onClick={() => signOff('needs_more')} disabled={!selectedRunId} style={buttonStyle('#9e6a03')}>
            Needs more
          </button>
          <button type="button" onClick={() => signOff('reject')} disabled={!selectedRunId} style={buttonStyle('#da3633')}>
            Reject
          </button>
        </div>
      </section>
    </main>
  );
}

const inputStyle: React.CSSProperties = {
  padding: '0.35rem 0.5rem',
  background: '#161b22',
  color: '#e6edf3',
  border: '1px solid #30363d',
  borderRadius: 6,
};

const textareaStyle: React.CSSProperties = {
  ...inputStyle,
  fontFamily: 'ui-monospace, SFMono-Regular, monospace',
  fontSize: '0.8rem',
  width: '100%',
};

const panelStyle: React.CSSProperties = {
  padding: '1rem',
  background: '#111620',
  border: '1px solid #21262d',
  borderRadius: 8,
  marginBottom: '1rem',
};

const headingStyle: React.CSSProperties = { fontSize: '1rem', margin: '0 0 0.75rem' };

const labelStyle: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: '0.25rem',
  fontSize: '0.8rem',
  color: '#8b949e',
};

const thStyle: React.CSSProperties = {
  textAlign: 'left',
  padding: '0.4rem',
  borderBottom: '1px solid #30363d',
  fontSize: '0.8rem',
  color: '#8b949e',
};

const tdStyle: React.CSSProperties = { padding: '0.4rem', borderBottom: '1px solid #21262d' };

function buttonStyle(background: string): React.CSSProperties {
  return {
    padding: '0.5rem 1rem',
    background,
    color: '#fff',
    border: 'none',
    borderRadius: 6,
    cursor: 'pointer',
  };
}
