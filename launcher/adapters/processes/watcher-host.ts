import { basename } from 'node:path';
import type { Read } from '../../ports/process.ts';
import type { WatchHost } from '../../ports/watcher.ts';
import { commandLineHas, spawnDetached, terminate } from './processes.ts';

export const watcherHost = (read: Read, cli: string): WatchHost => ({
  spawnWatcher: (log) => spawnDetached(process.execPath, [cli, 'watch'], log, 'harness watch'),
  isWatcher: (pid) => commandLineHas(read, pid, `${basename(cli)} watch`),
  stop: async (pid) => {
    await terminate(pid, { pollMs: 1000 });
  },
});
