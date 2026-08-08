import { promises as fs } from 'fs';
import path from 'path';
import * as yaml from 'js-yaml';

import { AurigaManager, GodMetadata, MetadataManager, Route } from '../integrations';

export interface VerifyCommandOptions {
  stateRoot?: string;
  manifest?: string;
  routing?: string;
  metadata?: string;
}

export interface ProvisionBindingManifest {
  god?: string;
  routes?: Route[];
  metadata?: GodMetadata[];
}

export type BindingKind = 'manifest' | 'route' | 'metadata';

export interface BindingCheck {
  kind: BindingKind;
  id: string;
  ok: boolean;
  message: string;
  expected?: Record<string, unknown>;
  actual?: Record<string, unknown>;
}

export interface BindingInspection {
  god: string;
  manifestPath: string;
  routingPath: string;
  metadataPath: string;
  checks: BindingCheck[];
  drift: BindingCheck[];
}

export interface VerifyResult extends BindingInspection {
  ok: boolean;
}

export async function verifyGod(
  god: string,
  options: VerifyCommandOptions = {}
): Promise<VerifyResult> {
  const inspection = await inspectGodBindings(god, options);

  return {
    ...inspection,
    ok: inspection.drift.length === 0
  };
}

export async function inspectGodBindings(
  godInput: string,
  options: VerifyCommandOptions = {}
): Promise<BindingInspection> {
  const god = normalizeGodName(godInput);
  const paths = await resolveBindingPaths(god, options);
  const manifestResult = await loadManifest(paths.manifestPath);

  if (!manifestResult.ok) {
    const check: BindingCheck = {
      kind: 'manifest',
      id: god,
      ok: false,
      message: manifestResult.error
    };

    return {
      god,
      manifestPath: paths.manifestPath,
      routingPath: paths.routingPath,
      metadataPath: paths.metadataPath,
      checks: [check],
      drift: [check]
    };
  }

  const manifest = manifestResult.manifest;
  const routeChecks = await inspectRoutes(paths.routingPath, manifest.routes ?? []);
  const metadataChecks = await inspectMetadata(paths.metadataPath, manifest.metadata ?? []);
  const checks = [...routeChecks, ...metadataChecks];

  return {
    god,
    manifestPath: paths.manifestPath,
    routingPath: paths.routingPath,
    metadataPath: paths.metadataPath,
    checks,
    drift: checks.filter((check) => !check.ok)
  };
}

async function inspectRoutes(
  routingPath: string,
  expectedRoutes: Route[]
): Promise<BindingCheck[]> {
  const config = await new AurigaManager(routingPath).load();
  const actualRoutes = config.routes ?? [];

  return expectedRoutes.map((expectedRoute) => {
    const actualRoute = actualRoutes.find((route) => route.path === expectedRoute.path);
    return compareBinding('route', expectedRoute.path, expectedRoute, actualRoute);
  });
}

async function inspectMetadata(
  metadataPath: string,
  expectedMetadata: GodMetadata[]
): Promise<BindingCheck[]> {
  const config = await new MetadataManager(metadataPath).load();
  const actualMetadata = config.gods ?? [];

  return expectedMetadata.map((expectedGod) => {
    const actualGod = actualMetadata.find((metadata) => metadata.id === expectedGod.id);
    return compareBinding('metadata', expectedGod.id, expectedGod, actualGod);
  });
}

function compareBinding(
  kind: Exclude<BindingKind, 'manifest'>,
  id: string,
  expected: Record<string, unknown>,
  actual?: Record<string, unknown>
): BindingCheck {
  if (actual === undefined) {
    return {
      kind,
      id,
      ok: false,
      message: `${kind} binding "${id}" is missing`,
      expected
    };
  }

  const driftedKey = Object.keys(expected).find((key) => !valuesMatch(expected[key], actual[key]));

  if (driftedKey !== undefined) {
    return {
      kind,
      id,
      ok: false,
      message: `${kind} binding "${id}" drifted at "${driftedKey}"`,
      expected,
      actual
    };
  }

  return {
    kind,
    id,
    ok: true,
    message: `${kind} binding "${id}" confirmed`,
    expected,
    actual
  };
}

async function resolveBindingPaths(
  god: string,
  options: VerifyCommandOptions
): Promise<{ manifestPath: string; routingPath: string; metadataPath: string }> {
  const stateRoot = path.resolve(options.stateRoot ?? process.cwd());

  return {
    manifestPath:
      options.manifest !== undefined
        ? path.resolve(options.manifest)
        : await findDefaultManifest(stateRoot, god),
    routingPath: path.resolve(options.routing ?? path.join(stateRoot, 'routing.yaml')),
    metadataPath: path.resolve(options.metadata ?? path.join(stateRoot, 'gods.yaml'))
  };
}

async function findDefaultManifest(stateRoot: string, god: string): Promise<string> {
  const candidates = [
    path.join(stateRoot, '.vulcan', 'bindings', `${god}.yaml`),
    path.join(stateRoot, '.vulcan', 'bindings', `${god}.yml`),
    path.join(stateRoot, '.vulcan', 'bindings', `${god}.json`)
  ];

  for (const candidate of candidates) {
    if (await exists(candidate)) {
      return candidate;
    }
  }

  return candidates[0];
}

async function loadManifest(
  manifestPath: string
): Promise<{ ok: true; manifest: ProvisionBindingManifest } | { ok: false; error: string }> {
  try {
    const content = await fs.readFile(manifestPath, 'utf8');
    const parsed = yaml.load(content);

    if (!isManifest(parsed)) {
      return {
        ok: false,
        error: `binding manifest "${manifestPath}" is invalid`
      };
    }

    return { ok: true, manifest: parsed };
  } catch (error) {
    if (isNodeError(error) && error.code === 'ENOENT') {
      return {
        ok: false,
        error: `binding manifest "${manifestPath}" was not found`
      };
    }

    throw error;
  }
}

function isManifest(value: unknown): value is ProvisionBindingManifest {
  if (!isRecord(value)) {
    return false;
  }

  return (
    (value.god === undefined || typeof value.god === 'string') &&
    (value.routes === undefined || isRouteArray(value.routes)) &&
    (value.metadata === undefined || isMetadataArray(value.metadata))
  );
}

function isRouteArray(value: unknown): value is Route[] {
  return Array.isArray(value) && value.every((item) => isRecord(item) && isString(item.path));
}

function isMetadataArray(value: unknown): value is GodMetadata[] {
  return Array.isArray(value) && value.every((item) => isRecord(item) && isString(item.id));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function valuesMatch(expected: unknown, actual: unknown): boolean {
  return JSON.stringify(expected) === JSON.stringify(actual);
}

async function exists(filePath: string): Promise<boolean> {
  try {
    await fs.access(filePath);
    return true;
  } catch (error) {
    if (isNodeError(error) && error.code === 'ENOENT') {
      return false;
    }

    throw error;
  }
}

function normalizeGodName(god: string): string {
  const normalized = god.trim();

  if (!/^[a-z][a-z0-9-]*[a-z0-9]$/.test(normalized)) {
    throw new Error('God name must be kebab-case and start with a lowercase letter.');
  }

  return normalized;
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && 'code' in error;
}
