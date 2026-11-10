import { randomUUID } from 'node:crypto';
import type { Equipment } from '../../shared/contracts.js';
import { createActivityEvent } from '../domain/evaluation.js';
import { DomainError } from '../domain/errors.js';
import { JsonStore } from '../store/json-store.js';
import { ToolDispatcher, type DispatchResult } from './tool-dispatcher.js';

export class ScriptedAgent {
  constructor(
    private readonly store: JsonStore,
    private readonly dispatcher: ToolDispatcher,
  ) {}

  async run(sessionId: string, workflowId: string, message: string): Promise<string> {
    await this.addModelEvent(workflowId, 'Scripted planner selected catalogue search', 'This deterministic fallback follows the same tool dispatcher; it is not a live model response.');
    const search = await this.callTool('search_equipment', { query: message }, sessionId, workflowId);
    if (!search.ok) return `I could not identify the requested equipment. ${search.message}`;

    const matches = readMatches(search);
    if (matches.length === 0) return 'I could not find a matching item in the equipment catalogue. Please clarify which equipment you need.';
    const equipment = matches[0];
    if (!equipment) return 'No equipment match was available.';

    await this.addModelEvent(workflowId, `Planner selected ${equipment.name}`, 'The scripted fallback selected the highest-scoring catalogue match.');
    let stock = await this.callTool('check_stock', { equipment_id: equipment.id, quantity: 1 }, sessionId, workflowId);
    if (!stock.ok && stock.code === 'STOCK_SERVICE_UNAVAILABLE') {
      await this.addModelEvent(workflowId, 'One safe retry', 'The stock check failed before a side effect. The runtime retries this read-only operation once.');
      stock = await this.callTool('check_stock', { equipment_id: equipment.id, quantity: 1 }, sessionId, workflowId);
    }
    if (!stock.ok) return `I could not confirm stock, so I did not create a request. ${stock.message}`;

    const stockData = stock.data as { available?: boolean; availableStock?: number } | undefined;
    if (!stockData?.available) {
      await this.addModelEvent(workflowId, 'Request path stopped', 'Inventory is insufficient. The application blocks policy and request creation.');
      return `${equipment.name} is out of stock (${stockData?.availableStock ?? 0} available). I did not create a request. You can choose an alternative item.`;
    }

    const policy = await this.callTool('check_policy', {
      equipment_id: equipment.id,
      purpose: message,
    }, sessionId, workflowId);
    if (!policy.ok) return `The application could not confirm the request policy. ${policy.message}`;

    const policyData = policy.data as { requiresManagerApproval?: boolean; reason?: string } | undefined;
    const created = await this.callTool('create_request', {
      equipment_id: equipment.id,
      quantity: 1,
      purpose: message,
    }, sessionId, workflowId);
    if (!created.ok) return `The application blocked request creation. ${created.message}`;

    const createdData = created.data as {
      request?: { id?: string; status?: string; equipment?: string };
      approvalId?: string;
      evaluation?: { passed?: boolean };
    } | undefined;
    const request = createdData?.request;
    if (request?.status === 'pending_approval') {
      return `I found ${equipment.name} and confirmed it is in stock. The policy requires manager approval. Request ${request.id} is saved and waiting for a trusted manager; I cannot approve it.\n\nPolicy: ${policyData?.reason ?? 'Manager approval required.'}`;
    }
    if (createdData?.evaluation?.passed) {
      return `Your request for ${equipment.name} was created and the application verified the result. Request ID: ${request?.id ?? 'available in the request record'}.`;
    }
    return 'The request was created, but the application did not verify the expected outcome. I stopped rather than retrying a possible side effect.';
  }

  private async callTool(
    name: string,
    args: Record<string, unknown>,
    sessionId: string,
    workflowId: string,
  ): Promise<DispatchResult> {
    const callId = `demo_call_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
    await this.addModelEvent(workflowId, `Planner requested ${name}`, 'Simulated structured function call for offline demo mode.', name, callId, args);
    return this.dispatcher.execute({ call_id: callId, name, arguments: JSON.stringify(args) }, sessionId, workflowId);
  }

  private async addModelEvent(
    workflowId: string,
    title: string,
    detail: string,
    toolName?: string,
    callId?: string,
    input?: unknown,
  ): Promise<void> {
    await this.store.mutate((state) => {
      const workflow = state.workflows.find((item) => item.id === workflowId);
      if (!workflow) throw new DomainError('Workflow not found.', 'WORKFLOW_NOT_FOUND', 404);
      workflow.events.push(createActivityEvent({
        category: 'model',
        status: 'info',
        title,
        detail,
        ...(toolName ? { toolName } : {}),
        ...(callId ? { callId } : {}),
        ...(input === undefined ? {} : { input }),
      }));
      workflow.updatedAt = new Date().toISOString();
    });
  }
}

function readMatches(result: DispatchResult): Equipment[] {
  const data = result.data as { matches?: Equipment[] } | undefined;
  return Array.isArray(data?.matches) ? data.matches : [];
}
