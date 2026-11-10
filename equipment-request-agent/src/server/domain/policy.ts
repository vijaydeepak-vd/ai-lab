import type { DemoStore, Equipment } from '../../shared/contracts.js';

export interface PolicyDecision {
  requiresManagerApproval: boolean;
  reason: string;
}

export function evaluateEquipmentPolicy(state: Readonly<DemoStore>, equipment: Equipment): PolicyDecision {
  const approvalPolicy = state.policies.find((policy) => policy.id === 'policy-high-value-equipment');
  const threshold = 1000;
  const requiresManagerApproval = Boolean(approvalPolicy?.requiresManagerApproval) && equipment.unitCost > threshold;
  return {
    requiresManagerApproval,
    reason: requiresManagerApproval
      ? `${equipment.name} costs ${formatCurrency(equipment.unitCost)}, above the ${formatCurrency(threshold)} approval threshold. ${approvalPolicy?.description ?? ''}`.trim()
      : `${equipment.name} is within the standard equipment policy; manager approval is not required.`,
  };
}

function formatCurrency(value: number): string {
  return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 }).format(value);
}
