// Read-only audit. Never turn a UAT review into a merge or test gate.
import fs from 'node:fs';
import path from 'node:path';
import yaml from 'js-yaml';

const kinds = new Set([
  'user-flow',
  'architecture',
  'data',
  'direction',
  'live-money',
  'public',
  'external-send',
  'irreversible'
]);
const reversible =
  /\b(words?|wording|labels?|copy|text|colou?rs?|spacing|icons?|item order|order of (?:the )?items|setting names?|names? of settings|content|defaults?)\b/i;
const approval =
  /\b(approv(?:e[ds]?|als?|ing)|sign[ -]?off|signs? off|signed off|said yes|says? yes|okays?|review by (?:the )?owner)\b/i;
const waived =
  /\b(?:no|without|never|does not (?:need|require)) (?:\w+ ){0,3}(?:approval|sign[ -]?off)|\bapproval (?:is )?not (?:needed|required)|\bnon[- ]blocking\b/i;
const consequential =
  /\b(publish(?:ing)?|sending|send to|go live|irreversible|live money|security (?:review|approval))\b/i;

function lines(value) {
  if (Array.isArray(value)) return value.flatMap(lines);
  if (value && typeof value === 'object') return Object.values(value).flatMap(lines);
  return String(value ?? '')
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function auditDecision(record, source) {
  if (!record || typeof record !== 'object' || Array.isArray(record)) {
    throw new Error(`Expected a story or ticket object in ${source}`);
  }
  const id = record.identifier ?? record.id ?? source;
  const findings = [];
  const blocked = (record.status_category ?? record.status) === 'blocked';
  const body = String(record.description ?? '');
  const kind =
    record.decision_kind ??
    record.metadata?.decision_kind ??
    body.match(/^\s*(?:[-*] )?decision_kind:\s*([\w-]+)/im)?.[1];
  if (blocked && !kinds.has(kind)) findings.push({ id, check: 'missing-or-invalid-decision-kind' });

  function inspect(text, field) {
    if (
      !reversible.test(text) ||
      !approval.test(text) ||
      waived.test(text) ||
      consequential.test(text)
    )
      return;
    findings.push({ id, check: 'approval-belongs-in-uat', field, text });
  }
  for (const s of lines(record.acceptance_criteria)) inspect(s, 'acceptance_criteria');
  for (const s of lines([
    record.blocker,
    record.blockers,
    record.blocked_reason,
    record.metadata?.blocked_reason
  ])) {
    inspect(s, 'blocker');
  }
  if (blocked) inspect(String(record.title ?? ''), 'title');
  let section = '';
  for (const line of lines(body)) {
    const text = line.replace(/\*\*/g, '');
    if (/^#+\s/.test(text)) section = '';
    if (/^(?:#+\s*)?(?:acceptance criteria|done when|ac\b)/i.test(text))
      section = 'acceptance_criteria';
    if (/^(?:#+\s*)?block(?:er|ed)\b/i.test(text)) section = 'blocker';
    if (
      section ||
      blocked ||
      /\b(?:waiting for|blocked (?:on|by)|requires? approval)\b/i.test(text)
    ) {
      inspect(text, section || 'blocker');
    }
  }
  return findings;
}

// Accept individual story files, story trees, and Multica issue get/list JSON.
export function checkDecisions(inputs) {
  let checked = 0;
  const findings = [];
  function read(file) {
    if (file !== '-' && fs.statSync(file).isDirectory()) {
      for (const child of fs.readdirSync(file, { withFileTypes: true })) {
        if (child.isDirectory() || (child.isFile() && /\.ya?ml$/i.test(child.name))) {
          read(path.join(file, child.name));
        }
      }
      return;
    }
    const text = fs.readFileSync(file === '-' ? 0 : file, 'utf8');
    const data = /\.ya?ml$/i.test(file)
      ? yaml.load(text, { schema: yaml.JSON_SCHEMA })
      : JSON.parse(text);
    const records = Array.isArray(data) ? data : (data?.issues ?? [data]);
    for (const record of records) {
      findings.push(...auditDecision(record, file));
      checked++;
    }
  }
  for (const input of inputs) read(input);
  if (!checked)
    throw new Error('No stories or tickets found. Pass a story file, directory or ticket JSON.');
  return { checked, findings };
}
