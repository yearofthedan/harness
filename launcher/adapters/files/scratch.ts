import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Scratch } from '../../ports/scratch.ts';

export const scratchFolders: Scratch = {
  within(prefix, work) {
    const folder = mkdtempSync(join(tmpdir(), `harness-${prefix}-`));
    try {
      return work(folder);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  },
  readFrom: (folder, name) => readFileSync(join(folder, name)),
};
