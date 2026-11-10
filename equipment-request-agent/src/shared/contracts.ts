export type UserRole = 'employee' | 'manager';
export type AgentMode = 'openai' | 'scripted';
export type FaultInjection = 'none' | 'stock_service_unavailable' | 'verification_mismatch';
export type RequestStatus = 'pending_approval' | 'approved' | 'submitted' | 'completed' | 'rejected';
export type WorkflowStatus = 'running' | 'awaiting_approval' | 'completed' | 'out_of_stock' | 'failed' | 'stopped';
export type ActivityCategory = 'model' | 'tool' | 'guardrail' | 'state' | 'approval' | 'evaluation';
export type ActivityStatus = 'info' | 'success' | 'pending' | 'blocked' | 'error';

export interface User {
  id: string;
  name: string;
  role: UserRole;
  department: string;
  email: string;
}

export interface Equipment {
  id: string;
  name: string;
  description: string;
  category: string;
  availableStock: number;
  unitCost: number;
}

export interface Policy {
  id: string;
  description: string;
  rule: string;
  requiresManagerApproval: boolean;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: string;
}

export interface ActivityEvent {
  id: string;
  category: ActivityCategory;
  status: ActivityStatus;
  title: string;
  detail: string;
  toolName?: string;
  callId?: string;
  input?: unknown;
  output?: unknown;
  createdAt: string;
  durationMs?: number;
}

export interface StockEvidence {
  equipmentId: string;
  quantity: number;
  available: boolean;
  availableStock: number;
  checkedAt: string;
}

export interface PolicyEvidence {
  equipmentId: string;
  purpose: string;
  requiresManagerApproval: boolean;
  reason: string;
  checkedAt: string;
}

export interface WorkflowTransition {
  state: string;
  label: string;
  createdAt: string;
}

export interface EvaluationCheck {
  key: string;
  label: string;
  passed: boolean;
  detail: string;
}

export interface EvaluationResult {
  passed: boolean;
  outcome: 'complete' | 'retry_safely' | 'stop_and_report';
  checks: EvaluationCheck[];
  evaluatedAt: string;
  summary: string;
}

export interface Workflow {
  id: string;
  sessionId: string;
  employeeId: string;
  status: WorkflowStatus;
  currentStep: string;
  searchedEquipmentIds: string[];
  stockChecks: Record<string, StockEvidence>;
  policyChecks: Record<string, PolicyEvidence>;
  requestId?: string;
  approvalId?: string;
  events: ActivityEvent[];
  transitions: WorkflowTransition[];
  evaluation?: EvaluationResult;
  createdAt: string;
  updatedAt: string;
}

export interface EquipmentRequest {
  id: string;
  workflowId: string;
  sessionId: string;
  employeeId: string;
  equipmentId: string;
  quantity: number;
  purpose: string;
  status: RequestStatus;
  requiresManagerApproval: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface Approval {
  id: string;
  requestId: string;
  workflowId: string;
  employeeId: string;
  status: 'pending' | 'approved' | 'rejected';
  requestedAt: string;
  reviewedAt?: string;
  reviewedBy?: string;
  note?: string;
}

export interface AuditEvent {
  id: string;
  actorId: string;
  action: string;
  entityType: string;
  entityId: string;
  detail: string;
  createdAt: string;
}

export interface AgentSession {
  id: string;
  userId: string;
  previousResponseId?: string;
  messages: ChatMessage[];
  workflowIds: string[];
  faultInjection: FaultInjection;
  createdAt: string;
  updatedAt: string;
}

export interface DemoStore {
  schemaVersion: number;
  users: User[];
  equipment: Equipment[];
  policies: Policy[];
  sessions: AgentSession[];
  workflows: Workflow[];
  requests: EquipmentRequest[];
  approvals: Approval[];
  auditEvents: AuditEvent[];
}

export interface DemoScenario {
  id: string;
  label: string;
  message: string;
  description: string;
  recommendedFault?: FaultInjection;
}

export interface DashboardData {
  session: Pick<AgentSession, 'id' | 'userId' | 'messages' | 'workflowIds' | 'faultInjection'>;
  user: User;
  equipment: Equipment[];
  requests: Array<EquipmentRequest & { equipmentName: string; employeeName: string }>;
  approvals: Array<Approval & { equipmentName: string; employeeName: string; requestStatus: RequestStatus }>;
  workflows: Workflow[];
}

export interface BootstrapData {
  mode: AgentMode;
  model: string;
  apiKeyConfigured: boolean;
  users: User[];
  scenarios: DemoScenario[];
  limits: { maxSteps: number; maxToolCalls: number };
}

export interface ChatResult {
  assistantMessage: string;
  events: ActivityEvent[];
  workflow: Workflow;
  dashboard: DashboardData;
}
