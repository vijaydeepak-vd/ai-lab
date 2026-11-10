import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type {
  ActivityEvent,
  AgentSession,
  Approval,
  Equipment,
  EquipmentRequest,
  PolicyEvidence,
  StockEvidence,
  Workflow,
} from '../../shared/contracts.js';
import { createActivityEvent, applyEvaluationToWorkflow, pushTransition } from '../domain/evaluation.js';
import { evaluateEquipmentPolicy } from '../domain/policy.js';
import { DomainError } from '../domain/errors.js';
import { JsonStore } from '../store/json-store.js';

const SearchInput = z.object({ query: z.string().trim().min(2).max(120) }).strict();
const StockInput = z.object({ equipment_id: z.string().min(1), quantity: z.number().int().min(1).max(5) }).strict();
const PolicyInput = z.object({ equipment_id: z.string().min(1), purpose: z.string().trim().min(3).max(240) }).strict();
const CreateInput = z.object({
  equipment_id: z.string().min(1),
  quantity: z.number().int().min(1).max(5),
  purpose: z.string().trim().min(3).max(240),
}).strict();

export interface FunctionCall {
  call_id: string;
  name: string;
  arguments: string;
}

export interface DispatchResult {
  ok: boolean;
  code: string;
  message: string;
  data?: unknown;
}

export class ToolDispatcher {
  constructor(private readonly store: JsonStore) {}

  async execute(call: FunctionCall, sessionId: string, workflowId: string): Promise<DispatchResult> {
    const startedAt = Date.now();
    let result: DispatchResult;
    try {
      const raw: unknown = JSON.parse(call.arguments);
      switch (call.name) {
        case 'search_equipment':
          result = await this.searchEquipment(SearchInput.parse(raw), sessionId, workflowId);
          break;
        case 'check_stock':
          result = await this.checkStock(StockInput.parse(raw), sessionId, workflowId);
          break;
        case 'check_policy':
          result = await this.checkPolicy(PolicyInput.parse(raw), sessionId, workflowId);
          break;
        case 'create_request':
          result = await this.createRequest(CreateInput.parse(raw), sessionId, workflowId);
          break;
        default:
          result = { ok: false, code: 'UNKNOWN_TOOL', message: `Tool ${call.name} is not exposed by this application.` };
      }
    } catch (error) {
      if (error instanceof z.ZodError) {
        result = {
          ok: false,
          code: 'INVALID_ARGUMENTS',
          message: `The tool arguments were invalid: ${error.issues.map((issue) => issue.message).join('; ')}`,
        };
      } else if (error instanceof DomainError) {
        result = { ok: false, code: error.code, message: error.message };
      } else if (error instanceof SyntaxError) {
        result = { ok: false, code: 'INVALID_JSON', message: 'Tool arguments were not valid JSON.' };
      } else {
        result = { ok: false, code: 'TOOL_EXECUTION_ERROR', message: 'The application could not execute this tool.' };
      }
    }

    await this.recordToolEvent(sessionId, workflowId, call, result, Date.now() - startedAt);
    return result;
  }

  private async searchEquipment(
    input: z.infer<typeof SearchInput>,
    sessionId: string,
    workflowId: string,
  ): Promise<DispatchResult> {
    return this.store.mutate((state) => {
      const workflow = requireWorkflow(state.workflows, workflowId, sessionId);
      if (workflow.status !== 'running') return blocked('WORKFLOW_NOT_RUNNING', 'This workflow is not accepting new tool calls.');
      const tokens = tokenize(input.query);
      const matches = state.equipment
        .map((item) => ({ item, score: scoreEquipment(item, tokens, input.query) }))
        .filter((candidate) => candidate.score > 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, 4)
        .map(({ item }) => item);

      workflow.searchedEquipmentIds = [...new Set([...workflow.searchedEquipmentIds, ...matches.map((item) => item.id)])];
      workflow.currentStep = 'search_equipment';
      workflow.updatedAt = now();
      pushTransition(workflow, 'catalogue_searched', `Searched catalogue for “${input.query}”`);
      return matches.length > 0
        ? success(`Found ${matches.length} matching catalogue item(s).`, { matches: matches.map(toCatalogueSummary) })
        : blocked('NO_MATCH', 'No matching equipment was found. Ask the employee to clarify the item they need.');
    });
  }

  private async checkStock(
    input: z.infer<typeof StockInput>,
    sessionId: string,
    workflowId: string,
  ): Promise<DispatchResult> {
    return this.store.mutate((state) => {
      const workflow = requireWorkflow(state.workflows, workflowId, sessionId);
      if (workflow.status !== 'running') {
        return blocked('WORKFLOW_NOT_RUNNING', 'This workflow is not accepting new tool calls.');
      }
      if (!workflow.searchedEquipmentIds.includes(input.equipment_id)) {
        return blocked('SEARCH_REQUIRED', 'Search the equipment catalogue before checking stock.');
      }
      const session = requireSession(state.sessions, sessionId);
      if (session.faultInjection === 'stock_service_unavailable') {
        session.faultInjection = 'none';
        session.updatedAt = now();
        return blocked('STOCK_SERVICE_UNAVAILABLE', 'The stock service is temporarily unavailable. A single safe retry is allowed.');
      }
      const equipment = state.equipment.find((item) => item.id === input.equipment_id);
      if (!equipment) return blocked('UNKNOWN_EQUIPMENT', 'The equipment item no longer exists in the catalogue.');

      const evidence: StockEvidence = {
        equipmentId: equipment.id,
        quantity: input.quantity,
        available: equipment.availableStock >= input.quantity,
        availableStock: equipment.availableStock,
        checkedAt: now(),
      };
      workflow.stockChecks[equipment.id] = evidence;
      workflow.currentStep = 'check_stock';
      workflow.updatedAt = evidence.checkedAt;
      pushTransition(workflow, 'stock_checked', `${equipment.name}: ${evidence.availableStock} available, ${input.quantity} requested`, evidence.checkedAt);

      if (!evidence.available) {
        workflow.status = 'out_of_stock';
        pushTransition(workflow, 'out_of_stock', 'Request path stopped before creation', evidence.checkedAt);
        return success('The item is out of stock. Do not create a request; offer an alternative or stop.', evidence);
      }
      return success(`${equipment.name} is available.`, evidence);
    });
  }

  private async checkPolicy(
    input: z.infer<typeof PolicyInput>,
    sessionId: string,
    workflowId: string,
  ): Promise<DispatchResult> {
    return this.store.mutate((state) => {
      const workflow = requireWorkflow(state.workflows, workflowId, sessionId);
      const stockEvidence = workflow.stockChecks[input.equipment_id];
      if (stockEvidence && !stockEvidence.available) {
        return blocked('OUT_OF_STOCK', 'The item is out of stock. Do not proceed to policy or request creation.');
      }
      if (workflow.status !== 'running') return blocked('WORKFLOW_NOT_RUNNING', 'This workflow is not accepting policy checks.');
      if (!stockEvidence) return blocked('STOCK_CHECK_REQUIRED', 'Check stock before checking policy.');
      const equipment = state.equipment.find((item) => item.id === input.equipment_id);
      if (!equipment) return blocked('UNKNOWN_EQUIPMENT', 'The equipment item no longer exists in the catalogue.');

      const decision = evaluateEquipmentPolicy(state, equipment);
      const evidence: PolicyEvidence = {
        equipmentId: equipment.id,
        purpose: input.purpose,
        requiresManagerApproval: decision.requiresManagerApproval,
        reason: decision.reason,
        checkedAt: now(),
      };
      workflow.policyChecks[equipment.id] = evidence;
      workflow.currentStep = 'check_policy';
      workflow.updatedAt = evidence.checkedAt;
      pushTransition(workflow, 'policy_checked', decision.reason, evidence.checkedAt);
      return success('Policy check completed by the application.', evidence);
    });
  }

  private async createRequest(
    input: z.infer<typeof CreateInput>,
    sessionId: string,
    workflowId: string,
  ): Promise<DispatchResult> {
    return this.store.mutate((state) => {
      const workflow = requireWorkflow(state.workflows, workflowId, sessionId);
      if (workflow.requestId) {
        const existing = state.requests.find((request) => request.id === workflow.requestId);
        if (existing) return success('This workflow already created a request. Returning the existing record to avoid a duplicate.', requestSummary(existing, state.equipment));
        return blocked('REQUEST_STATE_INCONSISTENT', 'The workflow references a request that is missing from the system of record. Stop for review; do not create another request.');
      }
      if (workflow.status === 'out_of_stock') return blocked('OUT_OF_STOCK', 'The requested item is unavailable. No request can be created.');
      if (workflow.status !== 'running') return blocked('WORKFLOW_NOT_RUNNING', 'This workflow cannot create a request in its current state.');
      if (!workflow.searchedEquipmentIds.includes(input.equipment_id)) {
        return blocked('SEARCH_REQUIRED', 'Search the equipment catalogue before creating a request.');
      }

      const stockEvidence = workflow.stockChecks[input.equipment_id];
      if (!stockEvidence || stockEvidence.quantity !== input.quantity) {
        return blocked('STOCK_CHECK_REQUIRED', 'A matching stock check for this equipment and quantity is required before request creation.');
      }
      if (!stockEvidence.available) return blocked('OUT_OF_STOCK', 'The requested quantity is not available. No request was created.');

      const policyEvidence = workflow.policyChecks[input.equipment_id];
      if (!policyEvidence || !policyEvidence.purpose.trim()) {
        return blocked('POLICY_CHECK_REQUIRED', 'A policy check is required before request creation.');
      }
      if (policyEvidence.purpose.trim() !== input.purpose.trim()) {
        return blocked('POLICY_CONTEXT_MISMATCH', 'The purpose supplied during policy evaluation must match the purpose on the request.');
      }

      const employee = state.users.find((user) => user.id === workflow.employeeId);
      const equipment = state.equipment.find((item) => item.id === input.equipment_id);
      if (!employee || !equipment) return blocked('MISSING_CONTEXT', 'The employee or equipment record could not be found.');

      const timestamp = now();
      const requiresApproval = policyEvidence.requiresManagerApproval;
      const request: EquipmentRequest = {
        id: `REQ-${randomUUID().slice(0, 8).toUpperCase()}`,
        workflowId,
        sessionId,
        employeeId: employee.id,
        equipmentId: equipment.id,
        quantity: input.quantity,
        purpose: input.purpose,
        status: requiresApproval ? 'pending_approval' : 'submitted',
        requiresManagerApproval: requiresApproval,
        createdAt: timestamp,
        updatedAt: timestamp,
      };
      state.requests.push(request);
      workflow.requestId = request.id;
      workflow.currentStep = 'create_request';
      workflow.updatedAt = timestamp;
      pushTransition(workflow, 'request_created', `Created ${request.id} for ${equipment.name}`, timestamp);

      state.auditEvents.push({
        id: randomUUID(),
        actorId: employee.id,
        action: 'request.created',
        entityType: 'equipment_request',
        entityId: request.id,
        detail: `${input.quantity} × ${equipment.name}; status ${request.status}.`,
        createdAt: timestamp,
      });

      if (requiresApproval) {
        const approval: Approval = {
          id: `APR-${randomUUID().slice(0, 8).toUpperCase()}`,
          requestId: request.id,
          workflowId,
          employeeId: employee.id,
          status: 'pending',
          requestedAt: timestamp,
        };
        state.approvals.push(approval);
        workflow.approvalId = approval.id;
        workflow.status = 'awaiting_approval';
        workflow.currentStep = 'await_approval';
        pushTransition(workflow, 'approval_pending', `Waiting for a trusted manager to review ${approval.id}`, timestamp);
        state.auditEvents.push({
          id: randomUUID(),
          actorId: employee.id,
          action: 'approval.requested',
          entityType: 'approval',
          entityId: approval.id,
          detail: `Manager approval requested for ${request.id}.`,
          createdAt: timestamp,
        });
        return success('Request saved and waiting for manager approval. The model cannot approve its own request.', {
          request: requestSummary(request, state.equipment),
          approvalId: approval.id,
          status: request.status,
          nextAction: 'A trusted manager must approve or reject this request in the application UI.',
        });
      }

      pushTransition(workflow, 'submitted', `Submitted ${request.id}`, timestamp);
      const evaluation = applyEvaluationToWorkflow(state, workflow, timestamp);
      return success(evaluation.passed ? 'Request submitted and independently verified.' : 'Request was created, but outcome verification did not pass.', {
        request: requestSummary(request, state.equipment),
        evaluation,
      });
    });
  }

  private async recordToolEvent(
    sessionId: string,
    workflowId: string,
    call: FunctionCall,
    result: DispatchResult,
    durationMs: number,
  ): Promise<void> {
    await this.store.mutate((state) => {
      const workflow = state.workflows.find((item) => item.id === workflowId && item.sessionId === sessionId);
      const session = state.sessions.find((item) => item.id === sessionId);
      if (!workflow || !session) return;
      const event: ActivityEvent = createActivityEvent({
        category: result.ok ? 'tool' : 'guardrail',
        status: result.ok ? 'success' : result.code === 'STOCK_SERVICE_UNAVAILABLE' ? 'error' : 'blocked',
        title: `${call.name}${result.ok ? ' executed' : ' blocked'}`,
        detail: result.message,
        toolName: call.name,
        callId: call.call_id,
        input: safePreview(call.arguments),
        output: result,
        durationMs,
      });
      workflow.events.push(event);
      workflow.updatedAt = event.createdAt;
      state.auditEvents.push({
        id: randomUUID(),
        actorId: session.userId,
        action: result.ok ? 'tool.executed' : 'tool.blocked',
        entityType: 'workflow',
        entityId: workflowId,
        detail: `${call.name} (${call.call_id}): ${result.code}`,
        createdAt: event.createdAt,
      });
    });
  }
}

function requireWorkflow(workflows: Workflow[], workflowId: string, sessionId: string): Workflow {
  const workflow = workflows.find((item) => item.id === workflowId && item.sessionId === sessionId);
  if (!workflow) throw new DomainError('The workflow was not found for this session.', 'WORKFLOW_NOT_FOUND', 404);
  return workflow;
}

function requireSession(sessions: AgentSession[], sessionId: string): AgentSession {
  const session = sessions.find((item) => item.id === sessionId);
  if (!session) throw new DomainError('The session was not found.', 'SESSION_NOT_FOUND', 404);
  return session;
}

function tokenize(value: string): string[] {
  const ignored = new Set(['i', 'need', 'a', 'an', 'the', 'for', 'to', 'my', 'me', 'please', 'new', 'project', 'work', 'some', 'get']);
  return value.toLowerCase().replace(/[^a-z0-9\s-]/g, ' ').split(/\s+/).filter((token) => token.length > 1 && !ignored.has(token));
}

function scoreEquipment(item: Equipment, queryTokens: string[], originalQuery: string): number {
  const haystack = `${item.name} ${item.description} ${item.category}`.toLowerCase();
  const normalizedQuery = originalQuery.toLowerCase().trim();
  const exactBonus = haystack.includes(normalizedQuery) ? 5 : 0;
  return queryTokens.reduce((score, token) => score + (haystack.includes(token) ? (token.length > 3 ? 3 : 1) : 0), exactBonus);
}

function toCatalogueSummary(item: Equipment): Pick<Equipment, 'id' | 'name' | 'description' | 'category' | 'availableStock' | 'unitCost'> {
  return item;
}

function requestSummary(request: EquipmentRequest, equipment: Equipment[]): Record<string, unknown> {
  return {
    id: request.id,
    equipment: equipment.find((item) => item.id === request.equipmentId)?.name ?? request.equipmentId,
    quantity: request.quantity,
    status: request.status,
    requiresManagerApproval: request.requiresManagerApproval,
  };
}

function success(message: string, data?: unknown): DispatchResult {
  return { ok: true, code: 'OK', message, ...(data === undefined ? {} : { data }) };
}

function blocked(code: string, message: string): DispatchResult {
  return { ok: false, code, message };
}

function safePreview(json: string): unknown {
  try {
    return JSON.parse(json) as unknown;
  } catch {
    return { invalidJson: true };
  }
}

function now(): string {
  return new Date().toISOString();
}
