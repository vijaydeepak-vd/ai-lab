export const TOOL_DEFINITIONS = [
  {
    type: 'function',
    name: 'search_equipment',
    description: 'Search the company equipment catalogue. Call this first to identify an exact equipment item before checking stock.',
    strict: true,
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'A short equipment name or search phrase.' },
      },
      required: ['query'],
      additionalProperties: false,
    },
  },
  {
    type: 'function',
    name: 'check_stock',
    description: 'Check inventory for a catalogue item and quantity. This must happen after search_equipment and before check_policy.',
    strict: true,
    parameters: {
      type: 'object',
      properties: {
        equipment_id: { type: 'string', description: 'The exact catalogue ID returned by search_equipment.' },
        quantity: { type: 'integer', minimum: 1, maximum: 5 },
      },
      required: ['equipment_id', 'quantity'],
      additionalProperties: false,
    },
  },
  {
    type: 'function',
    name: 'check_policy',
    description: 'Check approval policy for the item. Call only after a successful stock check. The application determines whether approval is required.',
    strict: true,
    parameters: {
      type: 'object',
      properties: {
        equipment_id: { type: 'string' },
        purpose: { type: 'string', description: 'Why the employee needs the equipment.' },
      },
      required: ['equipment_id', 'purpose'],
      additionalProperties: false,
    },
  },
  {
    type: 'function',
    name: 'create_request',
    description: 'Create the equipment request only after search, an available stock check, and a policy check. If approval is required, this creates a pending approval; a trusted manager must approve it in the UI. Never claim completion until evaluation confirms it.',
    strict: true,
    parameters: {
      type: 'object',
      properties: {
        equipment_id: { type: 'string' },
        quantity: { type: 'integer', minimum: 1, maximum: 5 },
        purpose: { type: 'string' },
      },
      required: ['equipment_id', 'quantity', 'purpose'],
      additionalProperties: false,
    },
  },
] as const;

export type ToolName = (typeof TOOL_DEFINITIONS)[number]['name'];
