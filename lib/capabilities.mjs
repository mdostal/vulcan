// Vulcan — capability management surface (skills · tools · MCPs).
//
// Second half of Vulcan's charter (memory: vulcan-provisioner-capability-manager):
// besides standing up repos, Vulcan installs/updates the *capabilities* a repo or
// node needs — Claude Code skills, agent skills, CLI tools, and MCP servers.
//
// This module ships a MINIMAL working `skill install` (copy a SKILL.md tree into a
// target's .claude/skills or plugin skills dir) plus a documented, injectable
// interface for tools/MCPs that the spec'd-out drivers will implement. Every
// action funnels through `run` / fs so it stays testable and deterministic.
import { run as defaultRun } from './exec.mjs';
import fs from 'node:fs';
import path from 'node:path';

/** Where a Claude Code skill lands for a given scope. */
export function skillTargetDir({
  scope = 'project',
  projectDir = process.cwd(),
  home = process.env.HOME
} = {}) {
  if (scope === 'user') return path.join(home, '.claude', 'skills');
  return path.join(projectDir, '.claude', 'skills');
}

/**
 * Install a skill by copying its directory (containing SKILL.md) into the target
 * skills dir. Idempotent: an existing skill of the same name is replaced.
 * Returns { ok, name, dest, detail }.
 */
export function installSkill(srcDir, opts = {}) {
  const name = opts.name || path.basename(srcDir.replace(/\/+$/, ''));
  const dir = skillTargetDir(opts);
  const dest = path.join(dir, name);
  try {
    if (!fs.existsSync(path.join(srcDir, 'SKILL.md'))) {
      return { ok: false, name, dest, detail: 'no SKILL.md in source' };
    }
    fs.mkdirSync(dir, { recursive: true });
    fs.rmSync(dest, { recursive: true, force: true });
    fs.cpSync(srcDir, dest, { recursive: true });
    return { ok: true, name, dest, detail: 'installed' };
  } catch (e) {
    return { ok: false, name, dest, detail: String(e.message) };
  }
}

/** List skills present in a scope. */
export function listSkills(opts = {}) {
  const dir = skillTargetDir(opts);
  try {
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((d) => d.isDirectory() && fs.existsSync(path.join(dir, d.name, 'SKILL.md')))
      .map((d) => d.name);
  } catch {
    return [];
  }
}

/**
 * Add an MCP server to a target's Claude Code config via the `claude mcp add`
 * CLI. SPEC-level in the MVP: the command shape is fixed and testable, but the
 * driver is opt-in (`--enable-mcp`) since MCP wiring is node/secret-sensitive.
 */
export function mcpAddArgs({ name, command, args = [], scope = 'project' } = {}) {
  if (!name || !command) throw new Error('mcp add needs { name, command }');
  return ['mcp', 'add', name, '--scope', scope, '--', command, ...args];
}

export function addMcp(spec, opts = {}) {
  const run = opts.run || defaultRun;
  const args = mcpAddArgs(spec);
  const r = run('claude', args, { cwd: opts.projectDir });
  return {
    ok: r.code === 0,
    name: spec.name,
    detail: (r.stderr || r.stdout || '').trim().slice(0, 200)
  };
}
