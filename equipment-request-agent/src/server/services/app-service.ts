import { randomUUID } from 'node:crypto';
import type {
  ActivityEvent,
  AgentMode,
  AgentSession,
  BootstrapData,
  DashboardData,
  DemoScenario,
  FaultInjection,
  User,
  Workflow,
} from '../../shared/contracts.js';
import { createActivityEvent, pushTransition } from '../domain/evaluation.js';
import { DomainError } from '../domain/errors.js';
import { JsonStore } from '../store/json-store.js';

const scenarios: DemoScenario[] = [
  {
    id: 'standard',
    label: 'Wireless keyboard',
    message: 'I need a wireless keyboard for my daily work.',
    description: 'In-stock equipment; no manager approval required.',
  },
  {
    id: 'approval',
    label: 'Developer laptop',
    message: 'I need a developer laptop for the new project.',
    description: 'In stock, but the high-value equipment policy requires approval.',
  },
  {
    id: 'out-of-stock',
    label: '4K monitor',
    message: 'I need a 4K monitor for my desk.',
    description: 'The catalogue item exists, but inventory is empty.',
  },
  {
    id: 'tool-retry',
    label: 'Stock service retry',
    message: 'I need a wireless keyboard for my daily work.',
    description: 'Inject one stock-service failure, then retry safely.',
    recommendedFault: 'stock_service_unavailable',
  },
  {
    id: 'verification',
    label: 'Verification mismatch',
    message: 'I need a wireless keyboard for my daily work.',
    description: 'Simulate a read-after-write mismatch; the system must not resubmit.',
    recommendedFault: 'verification_mismatch',
  },
];

export class AppService {
  constructor(
    private readonly store: JsonStore,
    private readonly mode: AgentMode,
    private readonly model: string,
    private readonly apiKeyConfigured: boolean,
    private readonly limits: { maxSteps: number; maxToolCalls: number },
  ) {}

  bootstrap(): BootstrapData {
    return {
      mode: this.mode,
      model: this.model,
      apiKeyConfigured: this.apiKeyConfigured,
      users: this.store.read((state) => state.users),
      scenarios,
      limits: this.limits,
    };
  }

  async createSession(userId: string): Promise<{ session: AgentSession; user: User }> {
    return this.store.mutate((state) => {
      const user = state.users.find((item) => item.id === userId);
      if (!user) throw new DomainError('Choose a valid demo identity.', 'UNKNOWN_USER', 400);
      const timestamp = new Date().toISOString();
      const session: AgentSession = {
        id: randomUUID(),
        userId: user.id,
        messages: [],
        workflowIds: [],
        faultInjection: 'none',
        createdAt: timestamp,
        updatedAt: timestamp,
      };
      state.sessions.push(session);
      state.auditEvents.push({
        id: randomUUID(),
        actorId: user.id,
        action: 'session.created',
        entityType: 'session',
        entityId: session.id,
        detail: `Demo session created for ${user.name} (${user.role}).`,
        createdAt: timestamp,
      });
      return { session, user };
    });
  }

  async startWorkflow(sessionId: string, userMessage: string): Promise<Workflow> {
    return this.store.mutate((state) => {
      const session = state.sessions.find((item) => item.id === sessionId);
      if (!session) throw new DomainError('This demo session has expired. Create a new session.', 'SESSION_NOT_FOUND', 404);
      const timestamp = new Date().toISOString();
      const workflow: Workflow = {
        id: randomUUID(),
        sessionId,
        employeeId: session.userId,
        status: 'running',
        currentStep: 'understand_request',
        searchedEquipmentIds: [],
        stockChecks: {},
        policyChecks: {},
        events: [],
        transitions: [],
        createdAt: timestamp,
        updatedAt: timestamp,
      };
      workflow.events.push(createActivityEvent({
        category: 'model',
        status: 'info',
        title: 'New user request',
        detail: userMessage,
      }, timestamp));
      pushTransition(workflow, 'started', 'User request received by the backend runtime', timestamp);
      state.workflows.push(workflow);
      session.workflowIds.push(workflow.id);
      session.messages.push({ id: randomUUID(), role: 'user', content: userMessage, createdAt: timestamp });
      session.updatedAt = timestamp;
      return workflow;
    });
  }

  async finishAssistantTurn(sessionId: string, workflowId: string, assistantMessage: string): Promise<void> {
    await this.store.mutate((state) => {
      const session = state.sessions.find((item) => item.id === sessionId);
      const workflow = state.workflows.find((item) => item.id === workflowId && item.sessionId === sessionId);
      if (!session || !workflow) return;
      const timestamp = new Date().toISOString();
      session.messages.push({ id: randomUUID(), role: 'assistant', content: assistantMessage, createdAt: timestamp });
      session.updatedAt = timestamp;
      const event: ActivityEvent = createActivityEvent({
        category: 'model',
        status: 'info',
        title: 'Assistant response',
        detail: assistantMessage,
      }, timestamp);
      workflow.events.push(event);
      workflow.updatedAt = timestamp;
    });
  }

  async setFaultInjection(sessionId: string, fault: FaultInjection): Promise<void> {
    await this.store.mutate((state) => {
      const session = state.sessions.find((item) => item.id === sessionId);
      if (!session) throw new DomainError('Session was not found.', 'SESSION_NOT_FOUND', 404);
      session.faultInjection = fault;
      session.updatedAt = new Date().toISOString();
    });
  }

  dashboard(sessionId: string): DashboardData {
    return this.store.read((state) => {
      const session = state.sessions.find((item) => item.id === sessionId);
      if (!session) throw new DomainError('Session was not found.', 'SESSION_NOT_FOUND', 404);
      const user = state.users.find((item) => item.id === session.userId);
      if (!user) throw new DomainError('Session user was not found.', 'SESSION_USER_NOT_FOUND', 404);
      const isManager = user.role === 'manager';
      const requests = state.requests
        .filter((request) => isManager || request.employeeId === user.id)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .map((request) => ({
          ...request,
          equipmentName: state.equipment.find((item) => item.id === request.equipmentId)?.name ?? request.equipmentId,
          employeeName: state.users.find((item) => item.id === request.employeeId)?.name ?? request.employeeId,
        }));
      const approvals = state.approvals
        .filter((approval) => isManager && approval.status === 'pending')
        .sort((a, b) => a.requestedAt.localeCompare(b.requestedAt))
        .map((approval) => {
          const request = state.requests.find((item) => item.id === approval.requestId);
          return {
            ...approval,
            equipmentName: state.equipment.find((item) => item.id === request?.equipmentId)?.name ?? request?.equipmentId ?? 'Unknown item',
            employeeName: state.users.find((item) => item.id === approval.employeeId)?.name ?? approval.employeeId,
            requestStatus: request?.status ?? 'rejected',
          };
        });
      const workflowIds = new Set(session.workflowIds);
      if (isManager) {
        for (const approval of state.approvals) workflowIds.add(approval.workflowId);
      }
      const workflows = state.workflows
        .filter((workflow) => workflowIds.has(workflow.id))
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
        .slice(0, 5);
      return {
        session: {
          id: session.id,
          userId: session.userId,
          messages: session.messages,
          workflowIds: session.workflowIds,
          faultInjection: session.faultInjection,
        },
        user,
        equipment: state.equipment,
        requests,
        approvals,
        workflows,
      };
    });
  }

  async reset(): Promise<void> {
    await this.store.reset();
  }
}
