import { execFileSync } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { compareVersions, validateReleaseManifest } from './release-manifest.mjs';

const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const name = (value) => typeof value === 'string' && value.length > 0 && value === value.trim();

function names(values, field) {
  if (!Array.isArray(values) || !values.every(name)) {
    throw new Error(`${field} must be a list of non-empty names`);
  }
  return new Set(values);
}

function parseSurface(doc) {
  if (!object(doc)) throw new Error('expected a surface object');
  const { config = [], routes = [], mcp = {}, schema_version: schema } = doc;
  const unknown = Object.keys(doc).filter(
    (k) => !['config', 'routes', 'mcp', 'schema_version'].includes(k)
  );
  if (unknown.length) throw new Error(`unknown surface fields: ${unknown.join(', ')}`);
  const keys = names(config, 'config');
  const api = names(routes, 'routes');
  for (const route of api) {
    if (!/^[A-Z-]+ \/\S*$/.test(route)) throw new Error(`expected METHOD /path: ${route}`);
  }
  if (!object(mcp)) throw new Error('mcp must map tool names to required inputs');
  const tools = new Map();
  for (const [tool, required] of Object.entries(mcp)) {
    if (!name(tool)) throw new Error('empty MCP tool name');
    tools.set(tool, names(required, `mcp.${tool}`));
  }
  if (schema !== undefined && (!Number.isSafeInteger(schema) || schema < 0)) {
    throw new Error('schema_version must be a non-negative integer');
  }
  if (!keys.size && !api.size && !tools.size && schema === undefined) {
    throw new Error('empty surface');
  }
  return { keys, api, tools, schema };
}

function readManifest(file, product) {
  const doc = JSON.parse(readFileSync(file, 'utf8'));
  const { errors } = validateReleaseManifest(doc, { product });
  if (errors.length) throw new Error(`${file}: ${errors.map((e) => e.message).join(', ')}`);
  return doc;
}

function readSurface(file, manifest, extract = false) {
  try {
    // Only execute an explicitly requested script from the current product checkout.
    if (extract) {
      const output = execFileSync(resolve('scripts/release-surface'), {
        encoding: 'utf8',
        timeout: 30000,
        stdio: ['ignore', 'pipe', 'pipe']
      });
      return parseSurface(JSON.parse(output));
    }
    const dir = realpathSync(dirname(file));
    const surface = manifest.surface ?? 'surface.json';
    if (/[/\\]/.test(surface) || surface === '.' || surface === '..') {
      throw new Error('surface must name a sibling file');
    }
    const path = realpathSync(join(dir, surface));
    if (dirname(path) !== dir) throw new Error('surface outside release directory');
    return parseSurface(JSON.parse(readFileSync(path, 'utf8')));
  } catch (error) {
    throw new Error(`${file} surface: ${error.message}`, { cause: error });
  }
}

function differences(before, after) {
  const changes = [];
  for (const key of before.keys) {
    if (!after.keys.has(key)) changes.push({ area: 'config', what: key });
  }
  for (const route of before.api) {
    if (!after.api.has(route)) changes.push({ area: 'api', what: route });
  }
  for (const [tool, inputs] of before.tools) {
    if (!after.tools.has(tool)) {
      changes.push({ area: 'mcp', what: tool });
      continue;
    }
    for (const input of after.tools.get(tool)) {
      if (!inputs.has(input)) changes.push({ area: 'mcp', what: `${tool} requires ${input}` });
    }
  }
  if (before.schema !== undefined && before.schema !== after.schema) {
    changes.push({
      area: 'data',
      what: `schema_version ${before.schema} -> ${after.schema ?? 'removed'}`
    });
  }
  return changes;
}

export function releaseGuard(previousFile, candidateFile, { extract = false } = {}) {
  const previous = readManifest(previousFile);
  const candidate = readManifest(candidateFile, previous.product);
  if (compareVersions(previous.version, candidate.version) >= 0) {
    throw new Error('candidate must be newer than the previous release');
  }
  const before = readSurface(previousFile, previous);
  const after = readSurface(candidateFile, candidate, extract);
  const changes = differences(before, after);
  const errors = [];
  for (const version of previous.breaking_versions) {
    if (!candidate.breaking_versions.includes(version))
      errors.push(`breaking_versions lost ${version}`);
  }
  for (const { area, what } of changes) {
    const named = candidate.breaks.some(
      (entry) =>
        entry.area === area &&
        (entry.what === what ||
          // The standard's example uses "scan.threads is now scan.workers".
          (area === 'config' &&
            entry.what.startsWith(what + ' is now ') &&
            after.keys.has(entry.what.slice(what.length + ' is now '.length))))
    );
    if (candidate.kind === 'easy' || !named) {
      errors.push(
        `${candidate.kind === 'easy' ? 'easy release breaks' : 'missing from breaks'}: ${area}: ${what}`
      );
    }
  }
  return { ok: !errors.length, changes, errors };
}
