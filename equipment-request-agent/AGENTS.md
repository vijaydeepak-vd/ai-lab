# Project guide for coding agents

## Purpose
Build and maintain a focused demo of an equipment-request agent harness for a 30–35 minute technical talk. Keep the workflow understandable and observable; do not turn it into a full procurement product.

## Architecture decisions
- React + Vite frontend.
- Node.js + TypeScript backend.
- OpenAI Responses API with native function calling and a custom application-owned agent loop. Do not introduce an agent framework.
- Mock application services: equipment catalogue, stock, policy, approvals, and request creation.
- JSON file persistence is for the prototype only.
- Four model-callable tools: `search_equipment`, `check_stock`, `check_policy`, and `create_request`.
- Identity is resolved from the server session, never from model tool arguments.
- A manager approval is a trusted UI/backend action, not an LLM tool.
- The evaluator inspects actual saved state before completion.

## Commands
- `npm run dev` starts the Express API and Vite UI.
- `npm run typecheck` checks TypeScript.
- `npm test` runs tests.
- `npm run build` builds the server and browser app.
- `npm run reset:demo` resets JSON state.

## Change rules
- Keep tool schemas strict and validate arguments again in the backend.
- Enforce prerequisites in code. Never rely only on the system prompt for access control or workflow order.
- Keep tool calls observable, including their original `call_id`.
- Never let the model approve its own request or supply the authenticated employee ID.
- Do not retry a request-creation side effect when its result is uncertain. Evaluate actual state first.
- Preserve the explicit distinction between live Responses API mode and scripted fallback mode.
- Update tests when changing domain rules, tool order, approval logic, or evaluation checks.
- Do not describe JSON file storage or the demo identity selector as production-ready.
