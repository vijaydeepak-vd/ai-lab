# Equipment Request Agent Harness

A focused demo project for the talk **Beyond the Brain: Building AI Agents You Can Trust**. An employee asks for equipment in a small React UI. The model can request four narrowly scoped tools. The Node.js backend validates and executes those tools, enforces request policy, persists workflow state, handles manager approval outside the model, and checks the actual request record before declaring success.

This is a talk/demo project, not a production procurement system.

## What the demo is meant to teach

- The model chooses a tool; the application owns its implementation and execution.
- Tool arguments are validated and tool order is enforced in backend code.
- The backend derives employee identity from the session rather than trusting model-supplied identity.
- `create_request` cannot run until the matching equipment has been searched, stock has been checked, and policy has been evaluated.
- A high-value request becomes `pending_approval`. Only a manager session can approve or reject it in the UI. There is no model-callable approval tool.
- The workflow persists conversation history, workflow checkpoints, requests, approvals, and audit events in JSON; the browser restores the selected demo session after refresh.
- Evaluation reads the saved request and checks the employee, equipment, approval and expected status. A model response alone cannot mark a request complete.
- The custom tool loop has step and tool-call limits. Request creation is idempotent within one workflow.

## Stack

- React 19 + Vite 8 UI.
- Node.js 22.16+ backend using Express 5 and TypeScript 7.
- OpenAI Node SDK 7.52.0 and the Responses API with native function calling.
- A custom application-owned agent loop. No agent framework.
- Zod for request/tool argument validation.
- A single JSON state file for the prototype. This is not a production database.

The model defaults to `gpt-6.1-sol`. The current OpenAI model catalogue lists GPT-6.1 Sol as a supported Responses API model. See [OpenAI models](https://developers.openai.com/api/docs/models) and the [function-calling guide](https://developers.openai.com/api/docs/guides/function-calling).

## Requirements

- Node.js 22.16 or newer. Node 22 is supported through April 2027; Node 26 is the current Active LTS line as of November 7, 2026. Use the Node line approved by your environment. See the [Node.js release schedule](https://github.com/nodejs/Release#release-schedule).
- npm.
- An OpenAI API key only for the live model mode.

## Run it

```bash
npm install
cp .env.example .env
npm run dev
```

For a production-style local run after compiling both the server and UI, use `npm run build` followed by `npm start`. The Express process serves the built UI from `dist/client`.

Open <http://localhost:5173>.

### Scripted fallback vs live model

With no `OPENAI_API_KEY`, the application starts in **Scripted fallback** mode. This is a deterministic planner that invokes the same backend tools and application services. It is useful for a reliable presentation when network access or API credentials are unavailable. The UI labels this mode clearly; it is not represented as a live model call.

To run the actual Responses API function-calling loop, add an API key to `.env`:

```dotenv
OPENAI_API_KEY=your_api_key_here
OPENAI_MODEL=gpt-6.1-sol
```

Restart `npm run dev`. The UI should show **Live Responses API**. The key stays on the server and is never sent to the browser.

The OpenAI implementation uses `response.output` to find `function_call` items, executes each through the local dispatcher, and returns `function_call_output` items using the original `call_id`. It continues with `previous_response_id`, re-sending the developer instructions on each request. This follows the current [Responses API function-calling flow](https://developers.openai.com/api/docs/guides/function-calling) and the [JavaScript SDK Responses examples](https://github.com/openai/openai-node/blob/main/docs/tools.md).

## Suggested live demo sequence

See [DEMO-RUNBOOK.md](./DEMO-RUNBOOK.md) for the timed walkthrough, expected trace, manager approval steps, reset instructions and fallback plan.

1. **Standard request:** stay signed in as Alex Morgan, choose **Wireless keyboard**, and send the request. Watch `search_equipment → check_stock → check_policy → create_request`, then inspect the evaluation checks and completed request record.
2. **Approval path:** send a **Developer laptop** request. It is saved as `pending_approval`. Switch the demo identity to Sam Rivera (Manager), approve it in the Approval inbox, and watch the application move it through approved, submitted, and completed after evaluation. Switch back to Alex to see the employee-side request record.
3. **Out of stock:** choose **4K monitor**. The catalogue finds the item, stock check reports zero, and the backend blocks policy evaluation and request creation.
4. **Retry path:** choose **Stock service retry**. The stock service fails once, the scripted fallback retries the read-only check, and the request can continue.
5. **Verification failure:** choose **Verification mismatch**. The request record is created, but the evaluator reports a mismatch. The application stops rather than blindly submitting a duplicate side effect.
6. **Permission boundary:** sign in as an employee and try the approval action through the API or UI. The backend rejects it. Approval is a trusted application action, not an agent tool.

The demo identity selector is only a local teaching aid. It stands in for authentication and role resolution; it is not real authentication. Demo session IDs are stored in browser local storage so you can return to an employee or manager session during the demonstration; this is convenience state, not a security boundary.

## Architecture

```mermaid
flowchart LR
  UI[React UI] --> API[Node.js API / session identity]
  API --> LOOP[Custom agent loop]
  LOOP --> MODEL[OpenAI Responses API]
  MODEL -->|function_call + call_id| DISPATCH[Tool dispatcher]
  DISPATCH --> VALIDATE[Zod + workflow prerequisites]
  VALIDATE --> SERVICES[Catalogue / stock / policy / request services]
  SERVICES --> STORE[(JSON state file)]
  SERVICES -->|function_call_output + same call_id| LOOP
  STORE --> EVAL[Deterministic outcome evaluator]
  MANAGER[Manager UI action] --> APPROVAL[Approval service]
  APPROVAL --> STORE
  EVAL --> UI
```

### Repository layout

```text
src/
  client/                 React UI and API client
  server/
    agent/                tool definitions, dispatcher, scripted and OpenAI loops
    domain/               policy and outcome evaluation
    services/             sessions, dashboard and trusted approval actions
    store/                atomic JSON file store
    index.ts              Express API
  shared/                 shared runtime and UI contracts
data/
  seed.json               users, equipment, policies and empty workflow collections
  runtime-store.json      generated persistent demo state (gitignored)
tests/                    backend/domain integration tests
```

## Tests and checks

```bash
npm run typecheck
npm test
npm run build
# or run all checks in one command
npm run check
```

Tests cover tool-order enforcement, out-of-stock blocking, policy checks, manager-only approval, idempotent request creation, verification mismatch handling, and persistence across a store reload.

Reset all demo data to the seed state with:

```bash
npm run reset:demo
```

## Demo storage and production boundary

The prototype writes one JSON document to `data/runtime-store.json` and uses an in-process write queue plus temp-file rename to avoid overlapping writes and partially written snapshots in one running process. This is useful for explaining session history, workflow checkpoints, business records and audit data. It does **not** provide multi-process coordination, database transactions, robust crash recovery across external side effects, database-grade concurrency, retention controls, backups, or production authentication.

For production, replace this JSON adapter with a transactional database and a durable workflow/event mechanism. Keep the application-owned tool dispatcher, policy checks, manager approval boundary, idempotency strategy, audit trail and deterministic outcome evaluator.

## Important limits for the talk

- The catalogue and policy service are seeded mocks. No real inventory, finance, identity, email, or procurement system is connected.
- The mock login is not a security mechanism.
- The OpenAI mode requires an API key, network access, and a model enabled for the API project. If live access is unavailable, use the clearly-labelled scripted fallback.
- The fallback demonstrates the application tool path and UI trace, not model reasoning or model-selected tool calls.
- JSON persistence is a prototype teaching choice, not the proposed production storage architecture.
