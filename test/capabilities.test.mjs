import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { skillTargetDir, installSkill, listSkills, mcpAddArgs } from '../lib/capabilities.mjs';

test('skillTargetDir resolves project vs user scope', () => {
  assert.equal(skillTargetDir({ scope: 'project', projectDir: '/p' }), '/p/.claude/skills');
  assert.equal(skillTargetDir({ scope: 'user', home: '/h' }), '/h/.claude/skills');
});

test('installSkill copies a SKILL.md tree and listSkills finds it', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-skill-'));
  const src = path.join(root, 'my-skill');
  fs.mkdirSync(src, { recursive: true });
  fs.writeFileSync(path.join(src, 'SKILL.md'), '# my-skill\n');
  const proj = path.join(root, 'proj');
  const res = installSkill(src, { scope: 'project', projectDir: proj });
  assert.equal(res.ok, true);
  assert.ok(fs.existsSync(path.join(proj, '.claude/skills/my-skill/SKILL.md')));
  assert.deepEqual(listSkills({ scope: 'project', projectDir: proj }), ['my-skill']);
});

test('installSkill rejects a dir without SKILL.md', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-skill-bad-'));
  const src = path.join(root, 'empty');
  fs.mkdirSync(src, { recursive: true });
  assert.equal(installSkill(src, { scope: 'project', projectDir: root }).ok, false);
});

test('mcpAddArgs builds a claude mcp add command', () => {
  assert.deepEqual(
    mcpAddArgs({ name: 'qdrant', command: 'uvx', args: ['mcp-server-qdrant'], scope: 'user' }),
    ['mcp', 'add', 'qdrant', '--scope', 'user', '--', 'uvx', 'mcp-server-qdrant'],
  );
  assert.throws(() => mcpAddArgs({ name: 'x' }));
});
