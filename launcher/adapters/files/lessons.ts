import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { LessonInbox } from '../../domain/lessons.ts';

const folders = (dir: string): string[] => existsSync(dir)
  ? readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name)
  : [];

const waiting = (file: string): number =>
  existsSync(file) ? readFileSync(file, 'utf8').match(/^## \d{4}-\d{2}-\d{2}\b/gm)?.length ?? 0 : 0;

// The inboxes that hold incidents: this machine's own, then each worker's, those of finished changes included.
export const lessonInboxes = (home: string, agentDirectory: string): LessonInbox[] => {
  const shared = join(home, 'shared');
  const workers = folders(shared).flatMap((repo) => folders(join(shared, repo)).map((change) => ({
    from: `${repo}/${change}`, waiting: waiting(join(shared, repo, change, 'lessons', 'inbox.md')),
  })));
  return [{ from: 'this machine', waiting: waiting(join(agentDirectory, 'lessons', 'inbox.md')) }, ...workers]
    .filter((inbox) => inbox.waiting > 0);
};
