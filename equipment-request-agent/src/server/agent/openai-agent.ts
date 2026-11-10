import OpenAI from 'openai';
import type { AgentSession, User } from '../../shared/contracts.js';
import { createActivityEvent } from '../domain/evaluation.js';
import { DomainError } from '../domain/errors.js';
import { JsonStore } from '../store/json-store.js';
import { buildAgentInstructions } from './instructions.js';
import { ToolDispatcher, type FunctionCall } from './tool-dispatcher.js';
import { TOOL_DEFINITIONS } from './tool-definitions.js';

export class OpenAIAgent {
  private readonly client: OpenAI;

  constructor(
    apiKey: string,
    private readonly model: string,
    private readonly maxAgentSteps: number,
    private readonly maxToolCalls: number,
    private readonly store: JsonStore,
    private readonly dispatcher: ToolDispatcher,
  ) {
    this.client = new OpenAI({ apiKey, timeout: 45_000, maxRetries: 1 });
  }

  async run(sessionId: string, workflowId: string, message: string): Promise<string> {
    const { session, user } = this.getContext(sessionId);
    const instructions = buildAgentInstructions(user);
    const tools = TOOL_DEFINITIONS as unknown as OpenAI.Responses.Tool[];
    let response = await this.client.responses.create({
      model: this.model,
      instructions,
      input: message,
      ...(session.previousResponseId ? { previous_response_id: session.previousResponseId } : {}),
      tools,
      tool_choice: 'auto',
      store: true,
    });
    await this.saveResponseId(sessionId, response.id);

    let toolCallCount = 0;
    let modelStep = 0;

    while (modelStep < this.maxAgentSteps) {
      modelStep += 1;
      if (response.status !== 'completed') {
        const details = response.incomplete_details ?? response.error;
        throw new Error(`OpenAI response ended with status ${response.status}: ${details ? JSON.stringify(details) : 'No additional details.'}`);
      }

      const calls = response.output.filter(
        (item): item is OpenAI.Responses.ResponseFunctionToolCall => item.type === 'function_call',
      );
      if (calls.length === 0) {
        return this.enforceOutcomeBoundary(sessionId, workflowId, response.output_text || 'I could not produce a response. Please try again.');
      }

      const outputs: OpenAI.Responses.ResponseInputItem[] = [];
      for (const call of calls) {
        toolCallCount += 1;
        if (toolCallCount > this.maxToolCalls) {
          outputs.push({
            type: 'function_call_output',
            call_id: call.call_id,
            output: JSON.stringify({ ok: false, code: 'TOOL_CALL_LIMIT_REACHED', message: 'The runtime tool-call limit was reached. Stop and report the current state.' }),
          });
          continue;
        }

        await this.recordModelDecision(workflowId, call);
        const dispatchResult = await this.dispatcher.execute(call as FunctionCall, sessionId, workflowId);
        outputs.push({
          type: 'function_call_output',
          call_id: call.call_id,
          output: JSON.stringify(dispatchResult),
        });
      }

      if (toolCallCount >= this.maxToolCalls || modelStep >= this.maxAgentSteps) {
        const cappedMessage = 'I paused this run because the configured tool or step limit was reached. Review the current request and workflow state before continuing.';
        return this.enforceOutcomeBoundary(sessionId, workflowId, cappedMessage);
      }

      response = await this.client.responses.create({
        model: this.model,
        instructions,
        previous_response_id: response.id,
        input: outputs,
        tools,
        tool_choice: 'auto',
        store: true,
      });
      await this.saveResponseId(sessionId, response.id);
    }

    return this.enforceOutcomeBoundary(sessionId, workflowId, 'I paused this run because the configured step limit was reached. Review the current request and workflow state before continuing.');
  }

  private getContext(sessionId: string): { session: AgentSession; user: User } {
    return this.store.read((state) => {
      const session = state.sessions.find((item) => item.id === sessionId);
      if (!session) throw new DomainError('Demo session not found.', 'SESSION_NOT_FOUND', 404);
      const user = state.users.find((item) => item.id === session.userId);
      if (!user) throw new DomainError('Demo user not found.', 'USER_NOT_FOUND', 404);
      return { session, user };
    });
  }

  private async saveResponseId(sessionId: string, responseId: string): Promise<void> {
    await this.store.mutate((state) => {
      const session = state.sessions.find((item) => item.id === sessionId);
      if (session) {
        session.previousResponseId = responseId;
        session.updatedAt = new Date().toISOString();
      }
    });
  }

  private async recordModelDecision(workflowId: string, call: OpenAI.Responses.ResponseFunctionToolCall): Promise<void> {
    await this.store.mutate((state) => {
      const workflow = state.workflows.find((item) => item.id === workflowId);
      if (!workflow) return;
      workflow.events.push(createActivityEvent({
        category: 'model',
        status: 'info',
        title: `Model requested ${call.name}`,
        detail: 'The model returned a structured function call. The backend still validates and authorizes it before execution.',
        toolName: call.name,
        callId: call.call_id,
        input: safeJson(call.arguments),
      }));
      workflow.currentStep = 'model_tool_request';
      workflow.updatedAt = new Date().toISOString();
    });
  }

  private enforceOutcomeBoundary(sessionId: string, workflowId: string, modelText: string): string {
    return this.store.read((state) => {
      const workflow = state.workflows.find((item) => item.id === workflowId && item.sessionId === sessionId);
      if (!workflow) return modelText;
      const request = workflow.requestId ? state.requests.find((item) => item.id === workflow.requestId) : undefined;
      if (workflow.status === 'completed' && request) {
        return `${modelText}\n\nVerified by the application: request ${request.id} is complete.`;
      }
      if (workflow.status === 'awaiting_approval' && request) {
        return `${modelText}\n\nStatus: request ${request.id} is saved and waiting for a manager. It is not complete yet.`;
      }
      if (workflow.status === 'out_of_stock') {
        return `${modelText}\n\nThe application confirmed that the item is out of stock. No request was created.`;
      }
      if (workflow.status === 'failed' && request?.status === 'submitted') {
        return 'The request record was created, but the application could not verify the expected final state. I stopped rather than submitting a duplicate. Please review the request and audit trail.';
      }
      if (modelText.toLowerCase().includes('completed') || modelText.toLowerCase().includes('successfully submitted')) {
        return 'I have not marked this request complete because the application outcome checks have not passed. Review the workflow trace for the last confirmed step.';
      }
      return modelText;
    });
  }
}

function safeJson(value: string): unknown {
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return value;
  }
}
