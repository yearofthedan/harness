import { basename, join } from 'node:path';
import type { Read } from '../../ports/process.ts';
import type { WatchHost } from '../../ports/watcher.ts';
import { pidFile } from './pid-file.ts';
import { commandLineHas, spawnDetached, terminate } from './processes.ts';

const logFile = (home: string) => join(home, 'watch.log');

export const watcherHost = (read: Read, cli: string, home: string): WatchHost => ({
  spawnWatcher: () => spawnDetached(process.execPath, [cli, 'watch'], logFile(home), 'harness watch'),
  log: logFile(home),
  pid: pidFile(join(home, 'watch.pid')),
  isWatcher: (pid) => commandLineHas(read, pid, `${basename(cli)} watch`),
  stop: async (pid) => {
    await terminate(pid, { pollMs: 1000 });
  },
});
