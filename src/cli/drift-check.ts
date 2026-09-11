import {
  BindingCheck,
  BindingInspection,
  inspectGodBindings,
  VerifyCommandOptions
} from './verify';

export interface DriftCheckResult extends BindingInspection {
  ok: boolean;
  drift: BindingCheck[];
}

export async function checkGodDrift(
  god: string,
  options: VerifyCommandOptions = {}
): Promise<DriftCheckResult> {
  const inspection = await inspectGodBindings(god, options);

  return {
    ...inspection,
    ok: inspection.drift.length === 0,
    drift: inspection.drift
  };
}
