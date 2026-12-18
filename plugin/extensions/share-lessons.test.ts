import assert from 'node:assert/strict';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { shareLessons } from './share-lessons.ts';

const worker = () => {
  const root = mkdtempSync(join(tmpdir(), 'share-lessons-'));
  const agent = join(root, 'agent');
  const shared = join(root, 'shared');
  mkdirSync(shared);
  return { root, agent, shared, local: join(agent, 'lessons'), target: join(shared, 'lessons') };
};

describe('shareLessons', () => {
  it("points the agent's lessons folder at the shared folder", () => {
    const { agent, shared, local, target } = worker();
    shareLessons(agent, shared);
    assert.equal(readlinkSync(local), target);
    writeFileSync(join(local, 'inbox.md'), '## 2026-12-19 · warp · s1\n');
    assert.equal(readFileSync(join(target, 'inbox.md'), 'utf8'), '## 2026-12-19 · warp · s1\n');
  });

  it('moves incidents already captured into the shared folder, after any already there', () => {
    const { agent, shared, local, target } = worker();
    mkdirSync(local, { recursive: true });
    writeFileSync(join(local, 'inbox.md'), '## 2026-12-18 · warp · s0\n');
    mkdirSync(target);
    writeFileSync(join(target, 'inbox.md'), '## 2026-12-17 · warp · old\n\n');
    shareLessons(agent, shared);
    assert.ok(lstatSync(local).isSymbolicLink());
    assert.equal(readFileSync(join(target, 'inbox.md'), 'utf8'), '## 2026-12-17 · warp · old\n\n## 2026-12-18 · warp · s0\n');
  });

  it('leaves a link that already points at the shared folder', () => {
    const { agent, shared, local, target } = worker();
    shareLessons(agent, shared);
    shareLessons(agent, shared);
    assert.equal(readlinkSync(local), target);
  });

  it('replaces a link that points elsewhere', () => {
    const { root, agent, shared, local, target } = worker();
    mkdirSync(agent);
    symlinkSync(join(root, 'elsewhere'), local);
    shareLessons(agent, shared);
    assert.equal(readlinkSync(local), target);
  });

  it('changes nothing when there is no shared folder', () => {
    const { root, agent, local } = worker();
    shareLessons(agent, join(root, 'missing'));
    assert.equal(existsSync(local), false);
  });
});
