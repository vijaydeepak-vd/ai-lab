import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FaultInjection } from '../src/shared/contracts.js';
import { AppService } from '../src/server/services/app-service.js';
import { ApprovalService } from '../src/server/services/approval-service.js';
import { ToolDispatcher } from '../src/server/agent/tool-dispatcher.js';
import { JsonStore } from '../src/server/store/json-store.js';
import { DomainError } from '../src/server/domain/errors.js';

let tempDir = '';
let store: JsonStore;
let app: AppService;
let dispatcher: ToolDispatcher;
let approvals: ApprovalService;

beforeEach(async () => {
  tempDir = await mkdtemp(path.join(tmpdir(), 'equipment-agent-test-'));
  store = new JsonStore(path.join(tempDir, 'state.json'), path.resolve('data/seed.json'));
  await store.init();
  app = new AppService(store, 'scripted', 'test-model', false, { maxSteps: 8, maxToolCalls: 10 });
  dispatcher = new ToolDispatcher(store);
  approvals = new ApprovalService(store);
});

afterEach(async () => {
  if (tempDir) await rm(tempDir, { recursive: true, force: true });
});

async function createEmployeeWorkflow(message = 'I need a laptop for a new project.') {
  const { session } = await app.createSession('employee-alex');
  const workflow = await app.startWorkflow(session.id, message);
  return { session, workflow };
}

async function tool(
  name: string,
  args: Record<string, unknown>,
  sessionId: string,
  workflowId: string,
) {
  return dispatcher.execute({
    call_id: `test_${Math.random().toString(16).slice(2)}`,
    name,
    arguments: JSON.stringify(args),
  }, sessionId, workflowId);
}

async function prepareLaptop(sessionId: string, workflowId: string) {
  const search = await tool('search_equipment', { query: 'developer laptop' }, sessionId, workflowId);
  expect(search.ok).toBe(true);
  const stock = await tool('check_stock', { equipment_id: 'laptop-pro', quantity: 1 }, sessionId, workflowId);
  expect(stock.ok).toBe(true);
  const policy = await tool('check_policy', {
    equipment_id: 'laptop-pro',
    purpose: 'Needed for the new engineering project.',
  }, sessionId, workflowId);
  expect(policy.ok).toBe(true);
}

describe('tool sequencing and backend guardrails', () => {
  it('blocks request creation until catalogue search, stock and policy checks exist', async () => {
    const { session, workflow } = await createEmployeeWorkflow();
    const earlyCreate = await tool('create_request', {
      equipment_id: 'laptop-pro',
      quantity: 1,
      purpose: 'Needed for the new engineering project.',
    }, session.id, workflow.id);
    expect(earlyCreate.ok).toBe(false);
    expect(earlyCreate.code).toBe('SEARCH_REQUIRED');

    const search = await tool('search_equipment', { query: 'developer laptop' }, session.id, workflow.id);
    expect(search.ok).toBe(true);
    const createBeforeChecks = await tool('create_request', {
      equipment_id: 'laptop-pro',
      quantity: 1,
      purpose: 'Needed for the new engineering project.',
    }, session.id, workflow.id);
    expect(createBeforeChecks.ok).toBe(false);
    expect(createBeforeChecks.code).toBe('STOCK_CHECK_REQUIRED');
  });

  it('does not create a request for an out-of-stock item', async () => {
    const { session, workflow } = await createEmployeeWorkflow('I need a 4K monitor.');
    await tool('search_equipment', { query: '4K monitor' }, session.id, workflow.id);
    const stock = await tool('check_stock', { equipment_id: '4k-monitor', quantity: 1 }, session.id, workflow.id);
    expect(stock.ok).toBe(true);
    expect((stock.data as { available: boolean }).available).toBe(false);

    const policy = await tool('check_policy', { equipment_id: '4k-monitor', purpose: 'Need a display.' }, session.id, workflow.id);
    expect(policy.ok).toBe(false);
    expect(policy.code).toBe('OUT_OF_STOCK');

    const create = await tool('create_request', { equipment_id: '4k-monitor', quantity: 1, purpose: 'Need a display.' }, session.id, workflow.id);
    expect(create.ok).toBe(false);
    expect(store.snapshot().requests).toHaveLength(0);
    expect(store.snapshot().workflows[0]?.status).toBe('out_of_stock');
  });

  it('requires the purpose used in policy evaluation to match the request', async () => {
    const { session, workflow } = await createEmployeeWorkflow();
    await tool('search_equipment', { query: 'wireless keyboard' }, session.id, workflow.id);
    await tool('check_stock', { equipment_id: 'wireless-keyboard', quantity: 1 }, session.id, workflow.id);
    await tool('check_policy', { equipment_id: 'wireless-keyboard', purpose: 'For daily work.' }, session.id, workflow.id);
    const create = await tool('create_request', {
      equipment_id: 'wireless-keyboard', quantity: 1, purpose: 'For a different purpose.',
    }, session.id, workflow.id);
    expect(create.ok).toBe(false);
    expect(create.code).toBe('POLICY_CONTEXT_MISMATCH');
  });

  it('reports a stock-service failure once, then allows a safe read-only retry', async () => {
    const { session, workflow } = await createEmployeeWorkflow('I need a wireless keyboard.');
    await tool('search_equipment', { query: 'wireless keyboard' }, session.id, workflow.id);
    await app.setFaultInjection(session.id, 'stock_service_unavailable');

    const first = await tool('check_stock', { equipment_id: 'wireless-keyboard', quantity: 1 }, session.id, workflow.id);
    expect(first.ok).toBe(false);
    expect(first.code).toBe('STOCK_SERVICE_UNAVAILABLE');

    const retry = await tool('check_stock', { equipment_id: 'wireless-keyboard', quantity: 1 }, session.id, workflow.id);
    expect(retry.ok).toBe(true);
    expect((retry.data as { available: boolean }).available).toBe(true);
  });

  it('does not accept further stock checks after the workflow reaches a terminal state', async () => {
    const { session, workflow } = await createEmployeeWorkflow('I need a wireless keyboard.');
    await tool('search_equipment', { query: 'wireless keyboard' }, session.id, workflow.id);
    await tool('check_stock', { equipment_id: 'wireless-keyboard', quantity: 1 }, session.id, workflow.id);
    await tool('check_policy', { equipment_id: 'wireless-keyboard', purpose: 'Daily work.' }, session.id, workflow.id);
    await tool('create_request', { equipment_id: 'wireless-keyboard', quantity: 1, purpose: 'Daily work.' }, session.id, workflow.id);

    const followUp = await tool('check_stock', { equipment_id: 'wireless-keyboard', quantity: 1 }, session.id, workflow.id);
    expect(followUp.ok).toBe(false);
    expect(followUp.code).toBe('WORKFLOW_NOT_RUNNING');
    expect(store.snapshot().workflows[0]?.status).toBe('completed');
  });
});

describe('request creation and verification', () => {
  it('creates a standard request and completes it only after deterministic evaluation', async () => {
    const { session, workflow } = await createEmployeeWorkflow('I need a wireless keyboard for daily work.');
    await tool('search_equipment', { query: 'wireless keyboard' }, session.id, workflow.id);
    await tool('check_stock', { equipment_id: 'wireless-keyboard', quantity: 1 }, session.id, workflow.id);
    await tool('check_policy', { equipment_id: 'wireless-keyboard', purpose: 'For daily work.' }, session.id, workflow.id);
    const create = await tool('create_request', { equipment_id: 'wireless-keyboard', quantity: 1, purpose: 'For daily work.' }, session.id, workflow.id);

    expect(create.ok).toBe(true);
    const state = store.snapshot();
    expect(state.requests).toHaveLength(1);
    expect(state.requests[0]?.status).toBe('completed');
    expect(state.workflows[0]?.status).toBe('completed');
    expect(state.workflows[0]?.evaluation?.passed).toBe(true);
    expect(state.workflows[0]?.evaluation?.checks).toHaveLength(5);
  });

  it('keeps a high-value request pending until a trusted manager approves it', async () => {
    const { session, workflow } = await createEmployeeWorkflow();
    await prepareLaptop(session.id, workflow.id);
    const create = await tool('create_request', {
      equipment_id: 'laptop-pro', quantity: 1, purpose: 'Needed for the new engineering project.',
    }, session.id, workflow.id);
    expect(create.ok).toBe(true);
    expect(store.snapshot().requests[0]?.status).toBe('pending_approval');
    expect(store.snapshot().workflows[0]?.status).toBe('awaiting_approval');

    const manager = await app.createSession('manager-sam');
    const approvalId = store.snapshot().approvals[0]?.id;
    expect(approvalId).toBeTruthy();
    await expect(approvals.decide(session.id, approvalId!, 'approve')).rejects.toMatchObject({ code: 'MANAGER_REQUIRED' });

    const result = await approvals.decide(manager.session.id, approvalId!, 'approve');
    expect(result.message).toContain('verified');
    const state = store.snapshot();
    expect(state.approvals[0]?.status).toBe('approved');
    expect(state.requests[0]?.status).toBe('completed');
    expect(state.workflows[0]?.status).toBe('completed');
    expect(state.workflows[0]?.evaluation?.passed).toBe(true);
  });

  it('prevents duplicate requests when create_request is repeated in the same workflow', async () => {
    const { session, workflow } = await createEmployeeWorkflow('I need a keyboard.');
    await tool('search_equipment', { query: 'wireless keyboard' }, session.id, workflow.id);
    await tool('check_stock', { equipment_id: 'wireless-keyboard', quantity: 1 }, session.id, workflow.id);
    await tool('check_policy', { equipment_id: 'wireless-keyboard', purpose: 'Daily work.' }, session.id, workflow.id);
    const args = { equipment_id: 'wireless-keyboard', quantity: 1, purpose: 'Daily work.' };
    const first = await tool('create_request', args, session.id, workflow.id);
    const second = await tool('create_request', args, session.id, workflow.id);
    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    expect(store.snapshot().requests).toHaveLength(1);
    expect(second.message).toContain('avoid a duplicate');
  });

  it('stops when verification disagrees with a committed side effect instead of submitting twice', async () => {
    const { session, workflow } = await createEmployeeWorkflow('I need a keyboard.');
    await app.setFaultInjection(session.id, 'verification_mismatch' satisfies FaultInjection);
    await tool('search_equipment', { query: 'wireless keyboard' }, session.id, workflow.id);
    await tool('check_stock', { equipment_id: 'wireless-keyboard', quantity: 1 }, session.id, workflow.id);
    await tool('check_policy', { equipment_id: 'wireless-keyboard', purpose: 'Daily work.' }, session.id, workflow.id);
    const create = await tool('create_request', { equipment_id: 'wireless-keyboard', quantity: 1, purpose: 'Daily work.' }, session.id, workflow.id);

    expect(create.ok).toBe(true);
    const state = store.snapshot();
    expect(state.requests).toHaveLength(1);
    expect(state.requests[0]?.status).toBe('submitted');
    expect(state.workflows[0]?.status).toBe('failed');
    expect(state.workflows[0]?.evaluation?.outcome).toBe('stop_and_report');
    expect(state.workflows[0]?.evaluation?.passed).toBe(false);
  });

  it('rejects self-approval and approval attempts from non-managers', async () => {
    const { session, workflow } = await createEmployeeWorkflow();
    await prepareLaptop(session.id, workflow.id);
    await tool('create_request', { equipment_id: 'laptop-pro', quantity: 1, purpose: 'Project work.' }, session.id, workflow.id);
    const approvalId = store.snapshot().approvals[0]?.id;
    expect(approvalId).toBeTruthy();

    const employee2 = await app.createSession('employee-jordan');
    await expect(approvals.decide(employee2.session.id, approvalId!, 'approve')).rejects.toMatchObject({ code: 'MANAGER_REQUIRED' });
    await expect(approvals.decide(session.id, approvalId!, 'approve')).rejects.toBeInstanceOf(DomainError);
  });
});

describe('JSON persistence', () => {
  it('persists sessions and request records across store instances', async () => {
    const { session, workflow } = await createEmployeeWorkflow('I need a keyboard.');
    await tool('search_equipment', { query: 'wireless keyboard' }, session.id, workflow.id);
    await tool('check_stock', { equipment_id: 'wireless-keyboard', quantity: 1 }, session.id, workflow.id);
    await tool('check_policy', { equipment_id: 'wireless-keyboard', purpose: 'Daily work.' }, session.id, workflow.id);
    await tool('create_request', { equipment_id: 'wireless-keyboard', quantity: 1, purpose: 'Daily work.' }, session.id, workflow.id);

    const reloaded = new JsonStore(path.join(tempDir, 'state.json'), path.resolve('data/seed.json'));
    await reloaded.init();
    expect(reloaded.snapshot().sessions).toHaveLength(1);
    expect(reloaded.snapshot().requests).toHaveLength(1);
    expect(reloaded.snapshot().workflows[0]?.status).toBe('completed');
  });
});
