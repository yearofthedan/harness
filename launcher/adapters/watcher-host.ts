import { basename } from 'node:path';
import type { Run } from '../ports/process.ts';
import type { WatchHost } from '../watch.ts';
import { commandLineHas, spawnDetached, terminate } from './processes.ts';

export const watcherHost = (run: Run, cli: string): WatchHost => ({
  spawnWatcher: (log) => spawnDetached(process.execPath, [cli, 'watch'], log, 'harness watch'),
  isWatcher: (pid) => commandLineHas(run, pid, `${basename(cli)} watch`),
  stop: async (pid) => {
    await terminate(pid, { pollMs: 1000 });
  },
});
