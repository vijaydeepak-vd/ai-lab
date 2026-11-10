import { randomUUID } from 'node:crypto';
import type {
  ActivityEvent,
  DemoStore,
  EvaluationCheck,
  EvaluationResult,
  Workflow,
} from '../../shared/contracts.js';

export function evaluateRequestOutcome(
  state: DemoStore,
  workflow: Workflow,
  now = new Date().toISOString(),
): EvaluationResult {
  const request = workflow.requestId
    ? state.requests.find((item) => item.id === workflow.requestId)
    : undefined;
  const equipment = request
    ? state.equipment.find((item) => item.id === request.equipmentId)
    : undefined;
  const approval = request?.requiresManagerApproval
    ? state.approvals.find((item) => item.requestId === request.id)
    : undefined;
  const faultSession = state.sessions.find((session) => session.id === workflow.sessionId);
  const injectMismatch = faultSession?.faultInjection === 'verification_mismatch';

  const checks: EvaluationCheck[] = [
    {
      key: 'request_exists',
      label: 'Request record exists',
      passed: Boolean(request),
      detail: request ? `Found request ${request.id}.` : 'No persisted request record was found.',
    },
    {
      key: 'correct_employee',
      label: 'Correct employee',
      passed: Boolean(request && request.employeeId === workflow.employeeId),
      detail: request?.employeeId === workflow.employeeId
        ? 'The request belongs to the signed-in employee.'
        : 'The saved request does not match the authenticated employee.',
    },
    {
      key: 'correct_equipment',
      label: 'Correct equipment',
      passed: Boolean(request && equipment && equipment.id === request.equipmentId),
      detail: equipment ? `${equipment.name} is recorded on the request.` : 'The referenced equipment could not be verified.',
    },
    {
      key: 'valid_approval',
      label: 'Valid approval, if required',
      passed: Boolean(request && (!request.requiresManagerApproval || approval?.status === 'approved')),
      detail: request?.requiresManagerApproval
        ? approval?.status === 'approved'
          ? 'A trusted manager approval is recorded.'
          : 'Manager approval is missing or incomplete.'
        : 'This request does not require manager approval.',
    },
    {
      key: 'expected_status',
      label: 'Expected request status',
      passed: Boolean(request && request.status === 'submitted' && !injectMismatch),
      detail: injectMismatch
        ? 'A simulated read-after-write mismatch was injected.'
        : request?.status === 'submitted'
          ? 'The request is in submitted state.'
          : `Expected submitted; observed ${request?.status ?? 'no request'}.`,
    },
  ];

  const passed = checks.every((check) => check.passed);
  const outcome: EvaluationResult['outcome'] = passed
    ? 'complete'
    : request?.status === 'submitted'
      ? 'stop_and_report'
      : 'retry_safely';

  if (faultSession && injectMismatch) faultSession.faultInjection = 'none';

  return {
    passed,
    outcome,
    checks,
    evaluatedAt: now,
    summary: passed
      ? 'The saved request matches the expected employee, equipment, approval and status conditions.'
      : outcome === 'stop_and_report'
        ? 'The application has a saved submission but verification did not pass. Do not repeat the side effect automatically.'
        : 'The expected outcome is not yet satisfied. The workflow can safely continue or retry after the blocking condition is resolved.',
  };
}

export function applyEvaluationToWorkflow(
  state: DemoStore,
  workflow: Workflow,
  now = new Date().toISOString(),
): EvaluationResult {
  const result = evaluateRequestOutcome(state, workflow, now);
  workflow.evaluation = result;
  workflow.updatedAt = now;
  workflow.currentStep = 'evaluate_outcome';

  const request = workflow.requestId
    ? state.requests.find((item) => item.id === workflow.requestId)
    : undefined;

  if (result.passed && request) {
    request.status = 'completed';
    request.updatedAt = now;
    workflow.status = 'completed';
    pushTransition(workflow, 'completed', 'Outcome verified', now);
  } else if (result.outcome === 'stop_and_report') {
    workflow.status = 'failed';
    pushTransition(workflow, 'verification_failed', 'Verification failed; no automatic resubmission', now);
  } else {
    workflow.status = 'failed';
    pushTransition(workflow, 'evaluation_incomplete', 'Expected conditions are not yet satisfied', now);
  }

  workflow.events.push({
    id: randomUUID(),
    category: 'evaluation',
    status: result.passed ? 'success' : 'error',
    title: result.passed ? 'Outcome verified' : 'Outcome check failed',
    detail: result.summary,
    output: result.checks,
    createdAt: now,
  });

  return result;
}

export function pushTransition(workflow: Workflow, stateName: string, label: string, at = new Date().toISOString()): void {
  workflow.transitions.push({ state: stateName, label, createdAt: at });
}

export function createActivityEvent(
  event: Omit<ActivityEvent, 'id' | 'createdAt'>,
  now = new Date().toISOString(),
): ActivityEvent {
  return { ...event, id: randomUUID(), createdAt: now };
}
