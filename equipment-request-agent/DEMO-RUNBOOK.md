# Live demo runbook

Use this guide for the 10–15 minute demonstration in **Beyond the Brain: Building AI Agents You Can Trust**.

## 1. Prepare before presenting

1. Install the dependencies with `npm install`.
2. Start the application with `npm run dev`.
3. Open <http://localhost:5173> and confirm the API badge shows **Scripted fallback** or **Live Responses API**.
4. Use the reset button once before the talk so the request table and approval inbox start clean.
5. Keep the demo identity on **Alex Morgan · employee**.

The scripted fallback is the reliable presentation path. It uses a deterministic planner and the same backend tool dispatcher, policy checks, services, state store and evaluator. It does **not** demonstrate model reasoning or model-selected calls. Use Live Responses API mode only when the API key, network and model access have already been tested.

## 2. Explain the screen before the first request

Point out the five visible areas:

- **Scenario controls:** standard, approval, out-of-stock, retry and verification-mismatch cases.
- **Employee workspace:** the request and the assistant's response.
- **Harness trace:** model decisions, tool calls, original `call_id`, backend results, guardrail blocks and evaluation events.
- **Current state:** workflow status, current step and saved transitions.
- **System of record / approval inbox:** actual request records and the trusted manager action.

Call out that the identity selector is a local teaching aid, not production authentication.

## 3. Scenario sequence

### A. Standard request — about 2 minutes

Select **Wireless keyboard**, then click **Send request**.

Expected path:

`search_equipment → check_stock → check_policy → create_request → evaluate`

Expected result:

- One request record is created.
- The request status is `completed` after the evaluator verifies it.
- The five deterministic checks pass.
- The trace shows each tool name and the original `call_id`.

Teaching point: the final assistant message is not the evidence of success; the saved record and evaluation are.

### B. Approval boundary — about 2 minutes

Switch to Alex if needed, select **Developer laptop**, and send it.

Expected result:

- The request is saved as `pending_approval`.
- The workflow becomes `awaiting_approval`.
- No model-callable approval tool exists.

Switch the demo identity to **Sam Rivera · manager**. The manager sees the pending item and the linked workflow trace. Approve it.

Expected transition:

`pending_approval → approved → submitted → completed`

Switch back to Alex to see the employee's request record and restored session.

Teaching point: approval is a trusted application action, not a decision the model can make for itself.

### C. Out-of-stock branch — about 1 minute

Select **4K monitor**, then send it.

Expected result:

- The catalogue finds the item.
- The stock service reports zero available.
- The workflow stops at `out_of_stock`.
- Policy evaluation and request creation are blocked.
- No request record is created.

Teaching point: the backend enforces prerequisites even if a model asks for a later tool.

### D. Safe retry — about 1 minute

Select **Stock service retry**, then send it.

Expected result:

- The first read-only stock check fails once.
- The one-shot fault injection clears.
- The scripted fallback retries the stock read.
- The request continues and is evaluated normally.

Teaching point: retry safety depends on the operation. This demo retries a read; it does not blindly repeat a side effect.

### E. Verification mismatch — about 1 minute

Select **Verification mismatch**, then send it.

Expected result:

- The request record is created and its status is `submitted`.
- A simulated read-after-write mismatch makes the expected-status check fail.
- The workflow moves to `failed` with outcome `stop_and_report`.
- The existing request is retained; no duplicate request is created.

Teaching point: a committed side effect with uncertain verification requires inspection, not a blind retry.

### F. Permission boundary — about 1 minute

Switch to an employee and attempt to use the approval action against a pending approval (or inspect the test that makes this call).

Expected result: the backend rejects the action with `MANAGER_REQUIRED`. A requester cannot approve their own request.

Teaching point: UI hiding is not the authorization boundary; the server checks the role.

## 4. Reset between rehearsals

Use the in-app reset button, or run:

```bash
npm run reset:demo
```

The reset restores `data/seed.json` into `data/runtime-store.json`.

## 5. Fallback plan

If Live Responses API mode fails during rehearsal or at the venue:

1. Remove or blank `OPENAI_API_KEY` in `.env`, or set `AGENT_MODE=scripted`.
2. Restart the dev servers.
3. Confirm the UI explicitly says **Scripted fallback**.
4. Run the same five scenarios. The workflow, backend checks, persistence and evaluation remain demonstrable.

Do not describe the scripted fallback as a live model call. Explain that it isolates the application-owned tool path so the rest of the harness can still be demonstrated reliably.

## 6. What this prototype does not prove

- The identity selector is not real authentication.
- Equipment catalogue, inventory and policy are seeded mock services.
- JSON persistence is for one local Node process; it is not a transactional production database.
- The in-process write queue and atomic rename are not distributed locking or multi-process transaction guarantees.
- There is no real procurement, email, finance, inventory or identity-system integration.
- Live model behavior depends on the configured API key, model access and network connection.
