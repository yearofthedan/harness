import { appendFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, rmSync, symlinkSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

// Keeps the worker's lessons in the shared folder that ../../README.md's "The shared folder" describes.

export const harnessShared = '/harness/shared';

export const shareLessons = (agentDirectory: string, shared: string): void => {
  if (!existsSync(shared)) return;
  const target = join(shared, 'lessons');
  const local = join(agentDirectory, 'lessons');
  mkdirSync(target, { recursive: true });
  const found = lstatSync(local, { throwIfNoEntry: false });
  if (found?.isSymbolicLink()) {
    if (readlinkSync(local) === target) return;
    rmSync(local);
  } else if (found) {
    for (const entry of readdirSync(local, { withFileTypes: true }).filter((file) => file.isFile())) {
      appendFileSync(join(target, entry.name), readFileSync(join(local, entry.name)));
    }
    rmSync(local, { recursive: true });
  }
  mkdirSync(agentDirectory, { recursive: true });
  symlinkSync(target, local);
};

export default function shareLessonsWithHost(): void {
  shareLessons(process.env.PI_CODING_AGENT_DIR ?? join(homedir(), '.omp', 'agent'), harnessShared);
}
