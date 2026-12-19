import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { PidRecord } from '../../ports/process.ts';

export const pidFile = (file: string): PidRecord => ({
  recorded: () => existsSync(file) ? Number(readFileSync(file, 'utf8').trim()) || undefined : undefined,
  record(pid) {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `${pid}\n`);
  },
  forget() {
    rmSync(file, { force: true });
  },
});
