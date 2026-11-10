import path from 'node:path';
import type { AgentMode } from '../shared/contracts.js';

try {
  process.loadEnvFile();
} catch {
  // A local .env file is optional; environment variables take precedence.
}

function positiveInt(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

const apiKey = process.env.OPENAI_API_KEY?.trim() || undefined;
const requestedMode = process.env.AGENT_MODE?.trim().toLowerCase();

if (requestedMode && requestedMode !== 'openai' && requestedMode !== 'scripted') {
  throw new Error("AGENT_MODE must be either 'openai' or 'scripted'.");
}

if (requestedMode === 'openai' && !apiKey) {
  throw new Error('AGENT_MODE=openai requires OPENAI_API_KEY. Add it to .env or use the scripted fallback.');
}

export const config = {
  port: positiveInt(process.env.PORT, 3001),
  dataFile: path.resolve(process.env.DATA_FILE || './data/runtime-store.json'),
  seedFile: path.resolve('./data/seed.json'),
  apiKey,
  model: process.env.OPENAI_MODEL?.trim() || 'gpt-6.1-sol',
  mode: (requestedMode === 'scripted' || (!requestedMode && !apiKey) ? 'scripted' : 'openai') as AgentMode,
  maxAgentSteps: positiveInt(process.env.MAX_AGENT_STEPS, 8),
  maxToolCalls: positiveInt(process.env.MAX_TOOL_CALLS, 10),
} as const;
