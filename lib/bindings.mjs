import fs from 'node:fs';
import path from 'node:path';
import yaml from 'js-yaml';

export function verifyProvisionBindings(godInput, opts = {}) {
  const inspection = inspectProvisionBindings(godInput, opts);

  return {
    ...inspection,
    ok: inspection.drift.length === 0
  };
}

export function checkProvisionDrift(godInput, opts = {}) {
  const inspection = inspectProvisionBindings(godInput, opts);

  return {
    ...inspection,
    ok: inspection.drift.length === 0,
    drift: inspection.drift
  };
}

export function inspectProvisionBindings(godInput, opts = {}) {
  const god = normalizeGodName(godInput);
  const paths = resolveBindingPaths(god, opts);
  const manifest = loadManifest(paths.manifestPath);

  if (!manifest.ok) {
    const check = {
      kind: 'manifest',
      id: god,
      ok: false,
      message: manifest.error
    };

    return {
      god,
      ...paths,
      checks: [check],
      drift: [check]
    };
  }

  const routing = readYamlObject(paths.routingPath);
  const metadata = readYamlObject(paths.metadataPath);
  const actualRoutes = Array.isArray(routing.routes) ? routing.routes : [];
  const actualMetadata = Array.isArray(metadata.gods) ? metadata.gods : [];
  const expectedRoutes = Array.isArray(manifest.value.routes) ? manifest.value.routes : [];
  const expectedMetadata = Array.isArray(manifest.value.metadata) ? manifest.value.metadata : [];
  const checks = [
    ...expectedRoutes.map((expected) =>
      compareBinding(
        'route',
        expected.path,
        expected,
        actualRoutes.find((actual) => actual?.path === expected.path)
      )
    ),
    ...expectedMetadata.map((expected) =>
      compareBinding(
        'metadata',
        expected.id,
        expected,
        actualMetadata.find((actual) => actual?.id === expected.id)
      )
    )
  ];

  return {
    god,
    ...paths,
    checks,
    drift: checks.filter((check) => !check.ok)
  };
}

function compareBinding(kind, id, expected, actual) {
  if (!isObject(actual)) {
    return {
      kind,
      id,
      ok: false,
      message: `${kind} binding "${id}" is missing`,
      expected
    };
  }

  const driftedKey = Object.keys(expected).find(
    (key) => JSON.stringify(expected[key]) !== JSON.stringify(actual[key])
  );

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

function resolveBindingPaths(god, opts) {
  const stateRoot = path.resolve(opts.stateRoot || process.cwd());

  return {
    manifestPath: opts.manifest ? path.resolve(opts.manifest) : findDefaultManifest(stateRoot, god),
    routingPath: path.resolve(opts.routing || path.join(stateRoot, 'routing.yaml')),
    metadataPath: path.resolve(opts.metadata || path.join(stateRoot, 'gods.yaml'))
  };
}

function findDefaultManifest(stateRoot, god) {
  const candidates = [
    path.join(stateRoot, '.vulcan', 'bindings', `${god}.yaml`),
    path.join(stateRoot, '.vulcan', 'bindings', `${god}.yml`),
    path.join(stateRoot, '.vulcan', 'bindings', `${god}.json`)
  ];

  return candidates.find((candidate) => fs.existsSync(candidate)) || candidates[0];
}

function loadManifest(manifestPath) {
  try {
    const parsed = yaml.load(fs.readFileSync(manifestPath, 'utf8'));

    if (!isManifest(parsed)) {
      return {
        ok: false,
        error: `binding manifest "${manifestPath}" is invalid`
      };
    }

    return { ok: true, value: parsed };
  } catch (error) {
    if (error?.code === 'ENOENT') {
      return {
        ok: false,
        error: `binding manifest "${manifestPath}" was not found`
      };
    }

    throw error;
  }
}

function readYamlObject(filePath) {
  try {
    const parsed = yaml.load(fs.readFileSync(filePath, 'utf8'));
    return isObject(parsed) ? parsed : {};
  } catch (error) {
    if (error?.code === 'ENOENT') {
      return {};
    }

    throw error;
  }
}

function isManifest(value) {
  return (
    isObject(value) &&
    (value.god === undefined || typeof value.god === 'string') &&
    (value.routes === undefined ||
      (Array.isArray(value.routes) &&
        value.routes.every((route) => isObject(route) && isNonEmptyString(route.path)))) &&
    (value.metadata === undefined ||
      (Array.isArray(value.metadata) &&
        value.metadata.every((metadata) => isObject(metadata) && isNonEmptyString(metadata.id))))
  );
}

function isObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function normalizeGodName(god) {
  const normalized = String(god || '').trim();

  if (!/^[a-z][a-z0-9-]*[a-z0-9]$/.test(normalized)) {
    throw new Error('God name must be kebab-case and start with a lowercase letter.');
  }

  return normalized;
}
