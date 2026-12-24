import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { lessonInboxes } from './lessons.ts';

const incident = (date: string) => `## ${date} · warp · s1\n- **What went wrong:** I left the door unlocked.\n\n`;

const folder = () => {
  const root = mkdtempSync(join(tmpdir(), 'lessons-'));
  const inbox = (dir: string, text: string) => {
    mkdirSync(join(root, dir, 'lessons'), { recursive: true });
    writeFileSync(join(root, dir, 'lessons', 'inbox.md'), text);
  };
  return { inbox, read: () => lessonInboxes(join(root, 'home'), join(root, 'agent')) };
};

describe('lessonInboxes', () => {
  it("counts the incidents waiting on this machine and in each worker's shared folder", () => {
    const { inbox, read } = folder();
    inbox('agent', incident('2026-12-20'));
    inbox('home/shared/warp/brave-yak', incident('2026-12-21') + incident('2026-12-22'));
    assert.deepEqual(read(), [{ from: 'this machine', waiting: 1 }, { from: 'warp/brave-yak', waiting: 2 }]);
  });

  it('counts entries only, and leaves out an inbox with none', () => {
    const { inbox, read } = folder();
    inbox('home/shared/warp/calm-heron', '# Inbox\n\n## How to write one\n');
    inbox('home/shared/warp/quiet-fern', `# Inbox\n${incident('2026-12-21')}`);
    assert.deepEqual(read(), [{ from: 'warp/quiet-fern', waiting: 1 }]);
  });

  it('finds none before any folder exists', () => {
    assert.deepEqual(folder().read(), []);
  });
});
