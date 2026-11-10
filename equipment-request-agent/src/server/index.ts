import express, { type ErrorRequestHandler, type Request, type Response } from 'express';
import path from 'node:path';
import { z } from 'zod';
import { config } from './config.js';
import { JsonStore } from './store/json-store.js';
import { AppService } from './services/app-service.js';
import { ApprovalService } from './services/approval-service.js';
import { ToolDispatcher } from './agent/tool-dispatcher.js';
import { OpenAIAgent } from './agent/openai-agent.js';
import { ScriptedAgent } from './agent/scripted-agent.js';
import { DomainError } from './domain/errors.js';

const store = new JsonStore(config.dataFile, config.seedFile);
await store.init();

const appService = new AppService(
  store,
  config.mode,
  config.model,
  Boolean(config.apiKey),
  { maxSteps: config.maxAgentSteps, maxToolCalls: config.maxToolCalls },
);
const approvalService = new ApprovalService(store);
const dispatcher = new ToolDispatcher(store);
const agent = config.mode === 'openai' && config.apiKey
  ? new OpenAIAgent(config.apiKey, config.model, config.maxAgentSteps, config.maxToolCalls, store, dispatcher)
  : new ScriptedAgent(store, dispatcher);

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '32kb' }));

app.get('/api/health', (_request, response) => {
  response.json({ ok: true, mode: config.mode, model: config.model, timestamp: new Date().toISOString() });
});

app.get('/api/bootstrap', (_request, response) => {
  response.json(appService.bootstrap());
});

app.post('/api/sessions', asyncRoute(async (request, response) => {
  const body = z.object({ userId: z.string().min(1) }).parse(request.body);
  const created = await appService.createSession(body.userId);
  response.status(201).json({ ...created, dashboard: appService.dashboard(created.session.id) });
}));

app.get('/api/dashboard', asyncRoute((request, response) => {
  const sessionId = z.string().min(1).parse(request.query.sessionId);
  response.json(appService.dashboard(sessionId));
}));

app.post('/api/chat', asyncRoute(async (request, response) => {
  const body = z.object({
    sessionId: z.string().min(1),
    message: z.string().trim().min(3).max(1200),
  }).parse(request.body);
  const workflow = await appService.startWorkflow(body.sessionId, body.message);
  try {
    const assistantMessage = await agent.run(body.sessionId, workflow.id, body.message);
    await appService.finishAssistantTurn(body.sessionId, workflow.id, assistantMessage);
    const updatedWorkflow = store.read((state) => state.workflows.find((item) => item.id === workflow.id));
    if (!updatedWorkflow) throw new DomainError('Workflow disappeared before it could be returned.', 'WORKFLOW_NOT_FOUND', 500);
    response.json({
      assistantMessage,
      events: updatedWorkflow.events,
      workflow: updatedWorkflow,
      dashboard: appService.dashboard(body.sessionId),
    });
  } catch (error) {
    const detail = error instanceof Error ? error.message : 'Unknown agent error.';
    const assistantMessage = config.mode === 'openai'
      ? `The live model call failed. No success was assumed. Check the API key, model access, and server logs. (${detail})`
      : 'The scripted demo agent could not complete this request. Check the workflow trace.';
    await appService.finishAssistantTurn(body.sessionId, workflow.id, assistantMessage);
    response.status(502).json({
      error: assistantMessage,
      workflow: store.read((state) => state.workflows.find((item) => item.id === workflow.id)),
      dashboard: appService.dashboard(body.sessionId),
    });
  }
}));

app.post('/api/approvals/:approvalId/decision', asyncRoute(async (request, response) => {
  const params = z.object({ approvalId: z.string().min(1) }).parse(request.params);
  const body = z.object({
    sessionId: z.string().min(1),
    decision: z.enum(['approve', 'reject']),
    note: z.string().max(240).optional(),
  }).parse(request.body);
  const result = await approvalService.decide(body.sessionId, params.approvalId, body.decision, body.note);
  response.json({ ...result, dashboard: appService.dashboard(body.sessionId) });
}));

app.post('/api/sessions/:sessionId/fault', asyncRoute(async (request, response) => {
  const params = z.object({ sessionId: z.string().min(1) }).parse(request.params);
  const body = z.object({
    fault: z.enum(['none', 'stock_service_unavailable', 'verification_mismatch']),
  }).parse(request.body);
  await appService.setFaultInjection(params.sessionId, body.fault);
  response.json({ dashboard: appService.dashboard(params.sessionId) });
}));

app.post('/api/demo/reset', asyncRoute(async (_request, response) => {
  await appService.reset();
  response.json({ ok: true, message: 'Demo data was reset to the seed state.' });
}));

// In production, serve the compiled React app from the same origin as the API.
const clientBuild = path.resolve('dist/client');
app.use(express.static(clientBuild));
app.use((request, response, next) => {
  if (request.method !== 'GET' || request.path.startsWith('/api/')) return next();
  response.sendFile(path.join(clientBuild, 'index.html'), (error) => {
    if (error) next(error);
  });
});

const errorHandler: ErrorRequestHandler = (error: unknown, _request: Request, response: Response, _next) => {
  if (error instanceof z.ZodError) {
    response.status(400).json({ error: 'Invalid request input.', details: error.issues.map((issue) => issue.message) });
    return;
  }
  if (error instanceof DomainError) {
    response.status(error.statusCode).json({ error: error.message, code: error.code });
    return;
  }
  const message = error instanceof Error ? error.message : 'Unexpected server error.';
  console.error('[api:error]', error);
  response.status(500).json({ error: message });
};
app.use(errorHandler);

app.listen(config.port, '0.0.0.0', () => {
  console.log(`Equipment Request Agent API running at http://localhost:${config.port}`);
  console.log(`Agent mode: ${config.mode}${config.mode === 'openai' ? ` (${config.model})` : ' (scripted fallback; no live model call)'}`);
  console.log(`JSON state: ${config.dataFile}`);
});

function asyncRoute(handler: (request: Request, response: Response) => Promise<void> | void) {
  return (request: Request, response: Response, next: (error?: unknown) => void): void => {
    Promise.resolve(handler(request, response)).catch(next);
  };
}
