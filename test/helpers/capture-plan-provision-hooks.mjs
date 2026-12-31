// Module loader hooks used only while regenerating the planProvision goldens
// (PANT-3946). They wrap lib/provision.mjs's planProvision export at load
// time so every call made directly from test/provision.test.mjs appends
// { state, opts, plan } to $CAPTURE_PLAN_FILE. lib/provision.mjs on disk is
// never changed.
export async function load(url, context, nextLoad) {
  const result = await nextLoad(url, context);
  if (!url.endsWith('/lib/provision.mjs')) return result;
  let source = String(result.source);
  const marker = 'export function planProvision(';
  if (!source.includes(marker)) throw new Error('capture hook: planProvision export not found');
  source = source.replace(marker, 'function __goldenPlanProvision(');
  source += `
import { appendFileSync as __goldenAppend } from 'node:fs';
export function planProvision(state, opts) {
  const plan = __goldenPlanProvision(state, opts);
  const caller = (new Error().stack || '').split('\\n')[2] || '';
  if (process.env.CAPTURE_PLAN_FILE && caller.includes('provision.test.mjs')) {
    __goldenAppend(process.env.CAPTURE_PLAN_FILE, JSON.stringify({ state, opts, plan }) + '\\n');
  }
  return plan;
}
`;
  return { ...result, source, shortCircuit: true };
}
