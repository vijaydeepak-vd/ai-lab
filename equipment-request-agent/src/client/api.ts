import type {
  AgentMode,
  BootstrapData,
  ChatResult,
  DashboardData,
  FaultInjection,
} from '../shared/contracts.js';

type ApiError = { error?: string; code?: string; details?: string[] };

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
  });
  const payload = await response.json() as T & ApiError;
  if (!response.ok) {
    const message = payload.error || payload.details?.join('; ') || `Request failed (${response.status}).`;
    throw new Error(message);
  }
  return payload;
}

export const api = {
  bootstrap: () => request<BootstrapData>('/api/bootstrap'),
  createSession: (userId: string) => request<{ dashboard: DashboardData }>('/api/sessions', {
    method: 'POST',
    body: JSON.stringify({ userId }),
  }),
  dashboard: (sessionId: string) => request<DashboardData>(`/api/dashboard?sessionId=${encodeURIComponent(sessionId)}`),
  sendMessage: (sessionId: string, message: string) => request<ChatResult>('/api/chat', {
    method: 'POST',
    body: JSON.stringify({ sessionId, message }),
  }),
  decideApproval: (sessionId: string, approvalId: string, decision: 'approve' | 'reject') => request<{
    message: string;
    dashboard: DashboardData;
  }>(`/api/approvals/${encodeURIComponent(approvalId)}/decision`, {
    method: 'POST',
    body: JSON.stringify({ sessionId, decision }),
  }),
  setFault: (sessionId: string, fault: FaultInjection) => request<{ dashboard: DashboardData }>(`/api/sessions/${encodeURIComponent(sessionId)}/fault`, {
    method: 'POST',
    body: JSON.stringify({ fault }),
  }),
  reset: () => request<{ ok: boolean; message: string }>('/api/demo/reset', { method: 'POST', body: '{}' }),
};

export function modeLabel(mode: AgentMode): string {
  return mode === 'openai' ? 'Live Responses API' : 'Scripted fallback';
}
