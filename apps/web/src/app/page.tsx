'use client';

import { useState } from 'react';
import type { AgentStreamEvent, RuntimeEngineId } from '@aura/contracts';

const API_BASE = process.env.NEXT_PUBLIC_AURA_API_URL ?? 'http://localhost:4000';

export default function AuraWorkspacePage() {
  const [tenantId, setTenantId] = useState('demo-tenant');
  const [workspaceId, setWorkspaceId] = useState('demo-workspace');
  const [engine, setEngine] = useState<RuntimeEngineId>('mastra');
  const [threadId, setThreadId] = useState<string | null>(null);
  const [prompt, setPrompt] = useState('');
  const [messages, setMessages] = useState<Array<{ role: string; content: string }>>([]);
  const [streaming, setStreaming] = useState(false);

  const headers = {
    'Content-Type': 'application/json',
    'x-aura-tenant-id': tenantId,
    'x-aura-workspace-id': workspaceId,
    'x-aura-user-id': 'preview-user',
  };

  async function ensureThread(): Promise<string> {
    if (threadId) return threadId;
    const res = await fetch(`${API_BASE}/v1/threads`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ title: 'Aura Web Session' }),
    });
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

      const reader = res.body?.getReader();
      const decoder = new TextDecoder();
      let assistantText = '';
      setMessages((prev) => [...prev, { role: 'assistant', content: '' }]);

      while (reader) {
        const { done, value } = await reader.read();
        if (done) break;
        const chunk = decoder.decode(value, { stream: true });
        for (const line of chunk.split('\n')) {
          if (!line.startsWith('data: ')) continue;
          const evt = JSON.parse(line.slice(6)) as AgentStreamEvent;
          if (evt.type === 'text_delta') {
            assistantText += evt.delta;
            setMessages((prev) => [
              ...prev.slice(0, -1),
              { role: 'assistant', content: assistantText },
            ]);
          } else if (evt.type === 'error') {
            assistantText += `\n[Error: ${evt.message}]`;
            setMessages((prev) => [
              ...prev.slice(0, -1),
              { role: 'assistant', content: assistantText },
            ]);
          }
        }
      }
    } finally {
      setStreaming(false);
    }
  }

  return (
    <main style={{ maxWidth: 880, margin: '0 auto', padding: '1.5rem' }}>
      <header style={{ display: 'flex', flexWrap: 'wrap', gap: '0.75rem', alignItems: 'center', marginBottom: '1.5rem' }}>
        <h1 style={{ fontSize: '1.25rem', margin: 0, flex: '1 1 auto' }}>Aura Platform · Modular Monolith</h1>
        <input
          aria-label="Tenant ID"
          value={tenantId}
          onChange={(e) => setTenantId(e.target.value)}
          style={{ padding: '0.35rem 0.5rem', background: '#161b22', color: '#e6edf3', border: '1px solid #30363d', borderRadius: 6 }}
        />
        <input
          aria-label="Workspace ID"
          value={workspaceId}
          onChange={(e) => setWorkspaceId(e.target.value)}
          style={{ padding: '0.35rem 0.5rem', background: '#161b22', color: '#e6edf3', border: '1px solid #30363d', borderRadius: 6 }}
        />
        <select
          aria-label="Orchestration Engine"
          value={engine}
          onChange={(e) => setEngine(e.target.value as RuntimeEngineId)}
          style={{ padding: '0.35rem 0.5rem', background: '#161b22', color: '#e6edf3', border: '1px solid #30363d', borderRadius: 6 }}
        >
          <option value="mastra">Engine: Mastra (TS)</option>
          <option value="hermes">Engine: Hermes (Bridge)</option>
        </select>
      </header>

      <section style={{ minHeight: 360, padding: '1rem', background: '#111620', border: '1px solid #21262d', borderRadius: 8, marginBottom: '1rem' }}>
        {messages.length === 0 ? (
          <p style={{ color: '#8b949e' }}>Start a governed conversation. Every run records metadata-only Venus Evidence.</p>
        ) : (
          messages.map((m, i) => (
            <div key={i} style={{ marginBottom: '0.75rem' }}>
              <strong style={{ color: m.role === 'user' ? '#79c0ff' : '#7ee787' }}>{m.role}: </strong>
              <span>{m.content}</span>
            </div>
          ))
        )}
      </section>

      <form onSubmit={sendMessage} style={{ display: 'flex', gap: '0.5rem' }}>
        <input
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          placeholder="Ask Aura..."
          style={{ flex: 1, padding: '0.6rem 0.75rem', background: '#161b22', color: '#e6edf3', border: '1px solid #30363d', borderRadius: 6 }}
        />
        <button
          type="submit"
          disabled={streaming}
          style={{ padding: '0.6rem 1.25rem', background: '#238636', color: '#fff', border: 'none', borderRadius: 6, cursor: 'pointer' }}
        >
          {streaming ? 'Streaming...' : 'Send'}
        </button>
      </form>
    </main>
  );
}
