'use client';

import { useState } from 'react';
import type { AgentStreamEvent, RuntimeEngineId } from '@aura/contracts';

const API_BASE = process.env.NEXT_PUBLIC_AURA_API_URL ?? 'http://localhost:4000';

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

interface FinanceResult {
  reconciliation: {
    matched: Array<{ ledgerId: string; bankId: string; dateDeltaDays: number; exact: boolean }>;
    unmatchedLedger: Array<{ id: string; amountMinor: number }>;
    unmatchedBank: Array<{ id: string; amountMinor: number }>;
    exceptions: Array<{ code: string; rowIds: string[]; detail: string }>;
    summary: { matchedCount: number; matchedAmountMinor: number; baseCurrency: string };
  };
  brief?: {
    currency: string;
    figures: FinanceFigure[];
    sourceRowRefs: string[];
  };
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

export default function AuraWorkspacePage() {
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
  const [finance, setFinance] = useState<FinanceResult | null>(null);
  const [financeStatus, setFinanceStatus] = useState('');

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'x-aura-tenant-id': tenantId,
    'x-aura-workspace-id': workspaceId,
    'x-aura-user-id': 'preview-user',
    ...(apiToken.trim() ? { authorization: `Bearer ${apiToken.trim()}` } : {}),
  };

  function resetSession(nextTenant: string, nextWorkspace: string): void {
    setTenantId(nextTenant);
    setWorkspaceId(nextWorkspace);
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
    if (!res.ok) throw new Error(await res.text());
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
      if (!res.ok) throw new Error(await res.text());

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
      if (!res.ok) throw new Error(await res.text());
      const data = (await res.json()) as EvidenceRun[];
      setRuns(data);
      setEvidenceStatus(`${data.length} evidence run(s) for ${tenantId}/${workspaceId}`);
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
      if (!res.ok) throw new Error(await res.text());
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
      if (!res.ok) throw new Error(await res.text());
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
      if (!res.ok) throw new Error(await res.text());
      const statement = (await res.json()) as { predicate?: { verdict?: string } };
      setEvidenceStatus(
        `Sign-off recorded: ${statement.predicate?.verdict ?? verdict} by preview-user`,
      );
    } catch (err) {
      setEvidenceStatus(err instanceof Error ? err.message : 'Sign-off failed');
    }
  }

  async function runFinance() {
    setFinanceStatus('Reconciling…');
    setFinance(null);
    try {
      const openingMinor = Math.round(Number(openingBalance) * 100);
      const res = await fetch(`${API_BASE}/v1/finance/reconcile`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          baseCurrency: 'EUR',
          ledgerCsv,
          bankCsv,
          includeBrief: true,
          title: 'Weekly finance and operations brief',
          period: '2026-01',
          ...(Number.isSafeInteger(openingMinor)
            ? { openingBalanceMinor: openingMinor, monthlyNetFlowsMinor: [-45000, 15000, 20000] }
            : {}),
        }),
      });
      if (!res.ok) throw new Error(await res.text());
      setFinance((await res.json()) as FinanceResult);
      setFinanceStatus('Deterministic figures — no model involved.');
    } catch (err) {
      setFinanceStatus(err instanceof Error ? err.message : 'Reconciliation failed');
    }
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
          Aura Platform · Governed Demo
        </h1>
        <input
          aria-label="Tenant ID"
          value={tenantId}
          onChange={(e) => resetSession(e.target.value, workspaceId)}
          style={inputStyle}
        />
        <input
          aria-label="Workspace ID"
          value={workspaceId}
          onChange={(e) => resetSession(tenantId, e.target.value)}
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
          Deterministic reconciliation, no model in the loop. Amounts are integer minor units and
          every figure keeps its source row ids.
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
        <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', marginTop: '0.75rem' }}>
          <label style={labelStyle}>
            Opening balance (EUR)
            <input value={openingBalance} onChange={(e) => setOpeningBalance(e.target.value)} style={inputStyle} />
          </label>
          <button type="button" onClick={runFinance} style={buttonStyle('#1f6feb')}>
            Reconcile &amp; build brief
          </button>
          <span style={{ color: '#8b949e' }}>{financeStatus}</span>
        </div>
        {finance && (
          <div style={{ marginTop: '1rem' }}>
            <div style={{ display: 'flex', gap: '1.5rem', flexWrap: 'wrap', marginBottom: '0.75rem' }}>
              <span>Matched: {finance.reconciliation.summary.matchedCount}</span>
              <span>Exceptions: {finance.reconciliation.exceptions.length}</span>
              <span>
                Unmatched ledger: {finance.reconciliation.unmatchedLedger.length} · bank:{' '}
                {finance.reconciliation.unmatchedBank.length}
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
                {finance.brief?.figures.map((figure) => (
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
            {finance.reconciliation.exceptions.length > 0 && (
              <ul style={{ color: '#d29922', marginBottom: 0 }}>
                {finance.reconciliation.exceptions.map((exception, i) => (
                  <li key={i}>
                    {exception.code}: {exception.rowIds.join(', ')} — {exception.detail}
                  </li>
                ))}
              </ul>
            )}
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
