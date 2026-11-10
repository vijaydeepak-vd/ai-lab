import { useCallback, useEffect, useMemo, useState } from 'react';
import type {
  ActivityEvent,
  BootstrapData,
  DashboardData,
  DemoScenario,
  FaultInjection,
  Workflow,
} from '../shared/contracts.js';
import { api, modeLabel } from './api.js';

const fallbackScenarios: DemoScenario[] = [
  { id: 'standard', label: 'Wireless keyboard', message: 'I need a wireless keyboard for my daily work.', description: 'In stock, no approval needed.' },
  { id: 'approval', label: 'Developer laptop', message: 'I need a developer laptop for the new project.', description: 'In stock, manager approval required.' },
  { id: 'out-of-stock', label: '4K monitor', message: 'I need a 4K monitor for my desk.', description: 'Catalogue match, but inventory is empty.' },
];

export default function App() {
  const [bootstrap, setBootstrap] = useState<BootstrapData | null>(null);
  const [selectedUserId, setSelectedUserId] = useState(() => localStorage.getItem('equipment-demo-user') || 'employee-alex');
  const [dashboard, setDashboard] = useState<DashboardData | null>(null);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [busyApprovalId, setBusyApprovalId] = useState<string | null>(null);
  const [fault, setFaultState] = useState<FaultInjection>('none');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [showAllEvents, setShowAllEvents] = useState(false);

  const initialize = useCallback(async (userId: string) => {
    setBusy(true);
    setError('');
    try {
      const storageKey = sessionStorageKey(userId);
      const savedSessionId = localStorage.getItem(storageKey);
      if (savedSessionId) {
        try {
          const restored = await api.dashboard(savedSessionId);
          if (restored.session.userId !== userId) throw new Error('Saved demo session belongs to another identity.');
          setDashboard(restored);
          setFaultState(restored.session.faultInjection);
          localStorage.setItem('equipment-demo-user', userId);
          return;
        } catch {
          localStorage.removeItem(storageKey);
        }
      }
      const result = await api.createSession(userId);
      setDashboard(result.dashboard);
      setFaultState(result.dashboard.session.faultInjection);
      localStorage.setItem('equipment-demo-user', userId);
      localStorage.setItem(storageKey, result.dashboard.session.id);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not create a demo session.');
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    api.bootstrap().then((data) => {
      if (!active) return;
      setBootstrap(data);
      const storedUser = data.users.some((user) => user.id === selectedUserId)
        ? selectedUserId
        : data.users.find((user) => user.role === 'employee')?.id ?? data.users[0]?.id ?? '';
      setSelectedUserId(storedUser);
      void initialize(storedUser);
    }).catch((cause: unknown) => {
      if (active) setError(cause instanceof Error ? cause.message : 'The API server is not reachable.');
    });
    return () => { active = false; };
    // The first session is intentionally created once after bootstrap.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const user = dashboard?.user;
  const activeWorkflow = dashboard?.workflows[0];
  const activeEvents = activeWorkflow?.events ?? [];
  const visibleEvents = showAllEvents ? activeEvents : activeEvents.slice(-9);
  const isManager = user?.role === 'manager';
  const scenarios = bootstrap?.scenarios ?? fallbackScenarios;

  const workflowStateLabel = useMemo(() => {
    if (!activeWorkflow) return 'Waiting for a request';
    const labels: Record<Workflow['status'], string> = {
      running: 'In progress',
      awaiting_approval: 'Waiting for approval',
      completed: 'Completed',
      out_of_stock: 'Out of stock',
      failed: 'Needs review',
      stopped: 'Stopped',
    };
    return labels[activeWorkflow.status];
  }, [activeWorkflow]);

  async function sendMessage(message = draft) {
    const content = message.trim();
    if (!content || !dashboard || busy) return;
    setDraft('');
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const result = await api.sendMessage(dashboard.session.id, content);
      setDashboard(result.dashboard);
      setFaultState(result.dashboard.session.faultInjection);
    } catch (cause) {
      if (cause instanceof Error) setError(cause.message);
      else setError('The agent run failed.');
      try {
        setDashboard(await api.dashboard(dashboard.session.id));
      } catch {
        // Keep the current dashboard visible if a refresh also fails.
      }
    } finally {
      setBusy(false);
    }
  }

  async function chooseScenario(scenario: DemoScenario) {
    if (!dashboard) return;
    setDraft(scenario.message);
    const nextFault = scenario.recommendedFault ?? 'none';
    setFaultState(nextFault);
    try {
      const result = await api.setFault(dashboard.session.id, nextFault);
      setDashboard(result.dashboard);
      setNotice(nextFault === 'none' ? `${scenario.label} selected.` : `${scenario.label} selected. Fault injection is armed for this session.`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not configure the scenario.');
    }
  }

  async function changeFault(nextFault: FaultInjection) {
    if (!dashboard) return;
    setFaultState(nextFault);
    try {
      const result = await api.setFault(dashboard.session.id, nextFault);
      setDashboard(result.dashboard);
      setNotice(nextFault === 'none' ? 'Fault injection cleared.' : 'Fault injection armed for the next matching step.');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not set fault injection.');
    }
  }

  async function decideApproval(approvalId: string, decision: 'approve' | 'reject') {
    if (!dashboard) return;
    setBusyApprovalId(approvalId);
    setError('');
    setNotice('');
    try {
      const result = await api.decideApproval(dashboard.session.id, approvalId, decision);
      setDashboard(result.dashboard);
      setNotice(result.message);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Approval action failed.');
    } finally {
      setBusyApprovalId(null);
    }
  }

  async function resetDemo() {
    const confirmed = window.confirm('Reset all demo requests, approvals, sessions and audit events to the seeded state?');
    if (!confirmed) return;
    setBusy(true);
    try {
      await api.reset();
      for (const demoUser of bootstrap?.users ?? []) localStorage.removeItem(sessionStorageKey(demoUser.id));
      setDashboard(null);
      setNotice('Demo data reset. Creating a fresh session…');
      await initialize(selectedUserId);
      setNotice('Demo data reset to the seeded state.');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not reset the demo.');
    } finally {
      setBusy(false);
    }
  }

  const messages = dashboard?.session.messages ?? [];

  if (!bootstrap && !error) {
    return <div className="loading-screen"><div className="loader-mark">EH</div><p>Starting the equipment request lab…</p></div>;
  }

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand-lockup">
          <div className="brand-mark">EH</div>
          <div>
            <div className="brand-name">Harness Lab</div>
            <div className="brand-caption">Equipment request workflow</div>
          </div>
        </div>
        <div className="topbar-actions">
          <span className={`mode-pill ${bootstrap?.mode === 'openai' ? 'mode-live' : 'mode-scripted'}`}>
            <span className="mode-dot" /> {bootstrap ? modeLabel(bootstrap.mode) : 'Connecting'}
          </span>
          <label className="identity-switcher">
            <span>Demo identity</span>
            <select
              value={selectedUserId}
              disabled={!bootstrap || busy || Boolean(busyApprovalId)}
              onChange={(event) => {
                const id = event.target.value;
                setSelectedUserId(id);
                setNotice('New session created for the selected demo identity.');
                void initialize(id);
              }}
            >
              {(bootstrap?.users ?? []).map((item) => (
                <option key={item.id} value={item.id}>{item.name} · {item.role}</option>
              ))}
            </select>
          </label>
          <button className="icon-button" type="button" onClick={() => void resetDemo()} disabled={!dashboard || busy} title="Reset demo data">
            <span aria-hidden="true">↻</span>
          </button>
        </div>
      </header>

      <main className="page-wrap">
        <section className="intro-row">
          <div>
            <div className="eyebrow">A WORKING AGENT, NOT A CHATBOT MOCKUP</div>
            <h1>Watch the harness do the work.</h1>
            <p className="intro-copy">An employee asks for equipment. The model requests tools, the backend enforces the rules, and the application verifies the saved result.</p>
          </div>
          <div className="intro-meta">
            <div className="meta-label">CURRENT SESSION</div>
            <div className="session-id">{dashboard?.session.id.slice(0, 8).toUpperCase() ?? '—'}</div>
            <div className="session-user">{user ? `${user.name} · ${user.department}` : 'Loading identity'}</div>
          </div>
        </section>

        {bootstrap?.mode === 'scripted' && (
          <div className="mode-notice">
            <span className="notice-icon">i</span>
            <div><strong>Scripted fallback is active.</strong> This path uses a deterministic planner and the same backend tools so the demo works without an API key. Add <code>OPENAI_API_KEY</code> to <code>.env</code> to demonstrate live Responses API function calling.</div>
          </div>
        )}

        {(error || notice) && (
          <div className={`feedback-banner ${error ? 'feedback-error' : 'feedback-info'}`}>
            <span>{error ? '!' : '✓'}</span>
            <p>{error || notice}</p>
            <button type="button" onClick={() => { setError(''); setNotice(''); }} aria-label="Dismiss">×</button>
          </div>
        )}

        <div className="workspace-grid">
          <aside className="left-rail">
            <section className="panel scenario-panel">
              <div className="panel-heading">
                <div><div className="panel-kicker">TRY A SCENARIO</div><h2>Start with a request</h2></div>
                <span className="step-count">01</span>
              </div>
              <div className="scenario-list">
                {scenarios.map((scenario, index) => (
                  <button key={scenario.id} className="scenario-card" type="button" onClick={() => void chooseScenario(scenario)} disabled={!dashboard || busy}>
                    <span className={`scenario-index scenario-${index % 4}`}>{String(index + 1).padStart(2, '0')}</span>
                    <span className="scenario-text"><strong>{scenario.label}</strong><small>{scenario.description}</small></span>
                    <span className="scenario-arrow">↗</span>
                  </button>
                ))}
              </div>
              <div className="fault-control">
                <label htmlFor="fault-mode">Fault injection</label>
                <select id="fault-mode" value={fault} onChange={(event) => void changeFault(event.target.value as FaultInjection)} disabled={!dashboard || busy}>
                  <option value="none">None</option>
                  <option value="stock_service_unavailable">Stock service fails once</option>
                  <option value="verification_mismatch">Verification mismatch</option>
                </select>
                <small>Faults are simulated in the demo services, not in the model.</small>
              </div>
            </section>

            <section className="panel guardrail-panel">
              <div className="panel-heading compact-heading">
                <div><div className="panel-kicker">BACKEND ENFORCEMENT</div><h2>Guardrails</h2></div>
                <span className="shield-icon">✓</span>
              </div>
              <ul className="guardrail-list">
                <li><span>✓</span> Identity comes from the session</li>
                <li><span>✓</span> Search before stock check</li>
                <li><span>✓</span> Stock and policy before creation</li>
                <li><span>✓</span> Manager-only approval</li>
                <li><span>✓</span> Bounded tool loop and idempotency</li>
              </ul>
            </section>
          </aside>

          <section className="panel conversation-panel">
            <div className="panel-heading conversation-heading">
              <div><div className="panel-kicker">EMPLOYEE WORKSPACE</div><h2>Equipment assistant</h2></div>
              <span className="live-indicator"><span /> {busy ? 'Running' : 'Ready'}</span>
            </div>
            <div className="conversation-body">
              {messages.length === 0 ? (
                <div className="empty-chat">
                  <div className="empty-illustration"><span>⌁</span><span>▣</span><span>↗</span></div>
                  <h3>What equipment do you need?</h3>
                  <p>Try a scenario or describe the request in your own words. The agent will search the catalogue and follow the application workflow.</p>
                  <div className="prompt-examples"><span>“I need a laptop for a project.”</span><span>“Can I get a wireless keyboard?”</span></div>
                </div>
              ) : (
                <div className="message-list">
                  {messages.map((message) => (
                    <article key={message.id} className={`message-row ${message.role === 'user' ? 'message-user' : 'message-assistant'}`}>
                      <div className="message-avatar">{message.role === 'user' ? initials(user?.name ?? 'U') : 'EH'}</div>
                      <div className="message-content">
                        <div className="message-meta"><strong>{message.role === 'user' ? user?.name ?? 'Employee' : 'Equipment Agent'}</strong><time>{formatTime(message.createdAt)}</time></div>
                        <p>{message.content}</p>
                      </div>
                    </article>
                  ))}
                  {busy && <div className="thinking-row"><span className="thinking-dots"><i /><i /><i /></span><span>Harness is processing the request…</span></div>}
                </div>
              )}
            </div>
            <form className="composer" onSubmit={(event) => { event.preventDefault(); void sendMessage(); }}>
              <textarea
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !event.shiftKey) {
                    event.preventDefault();
                    void sendMessage();
                  }
                }}
                placeholder="Describe the equipment you need…"
                rows={2}
                disabled={!dashboard || busy}
              />
              <div className="composer-footer">
                <span>Enter to send · Shift + Enter for a new line</span>
                <button className="send-button" type="submit" disabled={!draft.trim() || !dashboard || busy}>{busy ? 'Working…' : 'Send request'} <span>↗</span></button>
              </div>
            </form>
          </section>

          <aside className="right-rail">
            <section className="panel trace-panel">
              <div className="panel-heading">
                <div><div className="panel-kicker">OBSERVABILITY</div><h2>Harness trace</h2></div>
                <span className="trace-count">{activeEvents.length} events</span>
              </div>
              {!activeWorkflow ? (
                <div className="trace-empty"><span>◎</span><p>Tool calls, decisions and results will appear here.</p></div>
              ) : (
                <div className="event-list">
                  {visibleEvents.map((event) => <ActivityCard key={event.id} event={event} />)}
                  {activeEvents.length > 9 && <button className="show-events" type="button" onClick={() => setShowAllEvents((value) => !value)}>{showAllEvents ? 'Show fewer events' : `Show all ${activeEvents.length} events`}</button>}
                </div>
              )}
            </section>

            <section className="panel state-panel">
              <div className="panel-heading">
                <div><div className="panel-kicker">PERSISTED WORKFLOW</div><h2>Current state</h2></div>
                <span className={`state-pill state-${activeWorkflow?.status ?? 'idle'}`}>{workflowStateLabel}</span>
              </div>
              {activeWorkflow ? (
                <div className="state-body">
                  <div className="state-step"><span className="state-marker">↳</span><div><small>Current step</small><strong>{prettyStep(activeWorkflow.currentStep)}</strong></div></div>
                  <div className="transition-list">
                    {activeWorkflow.transitions.slice(-5).map((transition, index) => (
                      <div className="transition-item" key={`${transition.state}-${transition.createdAt}`}>
                        <span className={index === activeWorkflow.transitions.slice(-5).length - 1 ? 'transition-dot active' : 'transition-dot'} />
                        <span>{transition.label}</span>
                      </div>
                    ))}
                  </div>
                  {activeWorkflow.evaluation && <EvaluationSummary workflow={activeWorkflow} />}
                </div>
              ) : (
                <div className="state-placeholder"><p>Conversation history and workflow checkpoints will be saved as the request progresses.</p></div>
              )}
            </section>
          </aside>
        </div>

        <div className="lower-grid">
          <section className="panel records-panel">
            <div className="panel-heading">
              <div><div className="panel-kicker">SYSTEM OF RECORD</div><h2>Equipment requests</h2></div>
              <span className="record-count">{dashboard?.requests.length ?? 0} records</span>
            </div>
            {dashboard?.requests.length ? (
              <div className="table-scroll"><table className="records-table">
                <thead><tr><th>Request</th><th>Employee</th><th>Equipment</th><th>Status</th></tr></thead>
                <tbody>{dashboard.requests.slice(0, 5).map((request) => (
                  <tr key={request.id}><td className="request-id">{request.id}</td><td>{request.employeeName}</td><td>{request.equipmentName} × {request.quantity}</td><td><StatusBadge status={request.status} /></td></tr>
                ))}</tbody>
              </table></div>
            ) : <div className="empty-records">No requests yet. Start with a scenario to create the first record.</div>}
          </section>

          <section className="panel approvals-panel">
            <div className="panel-heading">
              <div><div className="panel-kicker">HUMAN CONTROL</div><h2>Approval inbox</h2></div>
              <span className="record-count">{dashboard?.approvals.length ?? 0} pending</span>
            </div>
            {isManager ? (
              dashboard?.approvals.length ? <div className="approval-list">
                {dashboard.approvals.map((approval) => (
                  <div className="approval-card" key={approval.id}>
                    <div className="approval-card-top"><strong>{approval.equipmentName}</strong><span>{approval.id}</span></div>
                    <p>{approval.employeeName} requested this item. The policy requires manager approval.</p>
                    <div className="approval-actions">
                      <button type="button" className="approve-button" disabled={busyApprovalId === approval.id} onClick={() => void decideApproval(approval.id, 'approve')}>{busyApprovalId === approval.id ? 'Saving…' : 'Approve'}</button>
                      <button type="button" className="reject-button" disabled={busyApprovalId === approval.id} onClick={() => void decideApproval(approval.id, 'reject')}>Reject</button>
                    </div>
                  </div>
                ))}
              </div> : <div className="empty-records">No approvals are waiting. Switch to the employee identity and submit a laptop request to create one.</div>
            ) : (
              <div className="approval-hint"><div className="approval-lock">⌑</div><div><strong>Approval is handled outside the model.</strong><p>When a request needs approval, switch to the manager identity. Only a manager session can record the decision.</p></div></div>
            )}
          </section>
        </div>

        <footer className="page-footer">
          <div><span className="footer-dot" /> Prototype storage: JSON file · one Node process</div>
          <div>Production needs a transactional database, durable queue/checkpoints, auth and operational monitoring.</div>
        </footer>
      </main>
    </div>
  );
}

function ActivityCard({ event }: { event: ActivityEvent }) {
  const icon = event.category === 'tool' ? 'ƒ' : event.category === 'model' ? '✳' : event.category === 'approval' ? '✓' : event.category === 'evaluation' ? '◎' : event.category === 'state' ? '▤' : '⛨';
  return (
    <article className={`activity-card activity-${event.category} status-${event.status}`}>
      <div className="activity-icon">{icon}</div>
      <div className="activity-copy">
        <div className="activity-title-row"><strong>{event.title}</strong><time>{formatTime(event.createdAt)}</time></div>
        <p>{event.detail}</p>
        {event.callId && <code className="call-id">call_id: {event.callId}</code>}
        {event.durationMs !== undefined && <span className="duration">{event.durationMs} ms</span>}
      </div>
      <span className="activity-status" title={event.status}>{event.status === 'success' ? '✓' : event.status === 'blocked' ? '!' : event.status === 'error' ? '×' : '·'}</span>
    </article>
  );
}

function EvaluationSummary({ workflow }: { workflow: Workflow }) {
  const evaluation = workflow.evaluation;
  if (!evaluation) return null;
  return (
    <div className={`evaluation-summary ${evaluation.passed ? 'evaluation-pass' : 'evaluation-fail'}`}>
      <div className="evaluation-header"><strong>{evaluation.passed ? 'Outcome checks passed' : 'Outcome needs review'}</strong><span>{evaluation.checks.filter((check) => check.passed).length}/{evaluation.checks.length}</span></div>
      {evaluation.checks.map((check) => (
        <div className="evaluation-check" key={check.key}><span>{check.passed ? '✓' : '×'}</span><span>{check.label}</span></div>
      ))}
    </div>
  );
}

function StatusBadge({ status }: { status: string }) {
  const normalized = status.replaceAll('_', ' ');
  return <span className={`request-status status-badge-${status}`}>{normalized}</span>;
}

function sessionStorageKey(userId: string): string {
  return `equipment-demo-session:${userId}`;
}

function initials(name: string): string {
  return name.split(' ').map((part) => part[0]).slice(0, 2).join('').toUpperCase();
}

function formatTime(value: string): string {
  return new Intl.DateTimeFormat('en-IN', { hour: '2-digit', minute: '2-digit' }).format(new Date(value));
}

function prettyStep(value: string): string {
  return value.replaceAll('_', ' ').replace(/\b\w/g, (character) => character.toUpperCase());
}
