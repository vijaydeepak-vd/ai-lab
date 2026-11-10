import { randomUUID } from 'node:crypto';
import type { Approval, User } from '../../shared/contracts.js';
import { applyEvaluationToWorkflow, createActivityEvent, pushTransition } from '../domain/evaluation.js';
import { DomainError } from '../domain/errors.js';
import { JsonStore } from '../store/json-store.js';

export class ApprovalService {
  constructor(private readonly store: JsonStore) {}

  async decide(
    sessionId: string,
    approvalId: string,
    decision: 'approve' | 'reject',
    note?: string,
  ): Promise<{ approval: Approval; workflowId: string; message: string }> {
    return this.store.mutate((state) => {
      const session = state.sessions.find((item) => item.id === sessionId);
      const user = session ? state.users.find((item) => item.id === session.userId) : undefined;
      if (!session || !user) throw new DomainError('Sign in to review this approval.', 'SESSION_NOT_FOUND', 401);
      if (user.role !== 'manager') throw new DomainError('Only a manager can approve or reject an equipment request.', 'MANAGER_REQUIRED', 403);

      const approval = state.approvals.find((item) => item.id === approvalId);
      if (!approval) throw new DomainError('Approval request was not found.', 'APPROVAL_NOT_FOUND', 404);
      if (approval.status !== 'pending') throw new DomainError(`This approval is already ${approval.status}.`, 'APPROVAL_ALREADY_DECIDED', 409);

      const request = state.requests.find((item) => item.id === approval.requestId);
      const workflow = state.workflows.find((item) => item.id === approval.workflowId);
      if (!request || !workflow) throw new DomainError('The linked request or workflow was not found.', 'APPROVAL_CONTEXT_MISSING', 409);
      if (request.employeeId === user.id) throw new DomainError('A requester cannot approve their own request.', 'SELF_APPROVAL_BLOCKED', 403);

      const timestamp = new Date().toISOString();
      approval.status = decision === 'approve' ? 'approved' : 'rejected';
      approval.reviewedAt = timestamp;
      approval.reviewedBy = user.id;
      if (note?.trim()) approval.note = note.trim().slice(0, 240);
      request.updatedAt = timestamp;
      workflow.updatedAt = timestamp;
      workflow.events.push(createActivityEvent({
        category: 'approval',
        status: decision === 'approve' ? 'success' : 'blocked',
        title: decision === 'approve' ? 'Manager approved request' : 'Manager rejected request',
        detail: note?.trim() || `${user.name} ${decision}d ${approval.id}.`,
        output: { approvalId, reviewedBy: user.id, decision },
      }, timestamp));

      state.auditEvents.push({
        id: randomUUID(),
        actorId: user.id,
        action: `approval.${decision === 'approve' ? 'approved' : 'rejected'}`, 
        entityType: 'approval',
        entityId: approval.id,
        detail: `${user.name} ${decision === 'approve' ? 'approved' : 'rejected'} request ${request.id}.`,
        createdAt: timestamp,
      });

      if (decision === 'reject') {
        request.status = 'rejected';
        workflow.status = 'stopped';
        workflow.currentStep = 'approval_rejected';
        pushTransition(workflow, 'approval_rejected', `Manager rejected the request: ${note?.trim() || 'No reason supplied.'}`, timestamp);
        return { approval, workflowId: workflow.id, message: 'The request was rejected. The workflow has stopped and the employee can review the reason.' };
      }

      request.status = 'approved';
      pushTransition(workflow, 'approved', `Approved by ${user.name}`, timestamp);
      request.status = 'submitted';
      pushTransition(workflow, 'submitted', `Submitted ${request.id} after approval`, timestamp);
      workflow.status = 'running';
      workflow.currentStep = 'evaluate_outcome';
      const evaluation = applyEvaluationToWorkflow(state, workflow, timestamp);
      return {
        approval,
        workflowId: workflow.id,
        message: evaluation.passed
          ? 'Approval recorded. The request was submitted and its final state was verified.'
          : 'Approval was recorded, but outcome verification did not pass. The workflow has stopped for review.',
      };
    });
  }
}

export function isManager(user: User | undefined): boolean {
  return user?.role === 'manager';
}
