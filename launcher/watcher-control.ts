import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { shipping } from './auto-ship.ts';

export type WatchHost = {
  spawnWatcher(log: string): number;
  isWatcher(pid: number): boolean;
  stop(pid: number): Promise<void>;
};

const recordedPid = (pidFile: string): number | undefined =>
  existsSync(pidFile) ? Number(readFileSync(pidFile, 'utf8').trim()) || undefined : undefined;

export const watchControl = (home: string, host: WatchHost, say: (line: string) => void) => {
  const pidFile = join(home, 'watch.pid');
  const log = join(home, 'watch.log');

  const running = (): number | undefined => {
    const pid = recordedPid(pidFile);
    return pid !== undefined && host.isWatcher(pid) ? pid : undefined;
  };

  const stopRunning = async () => {
    const pid = running();
    if (pid === undefined) {
      say('watcher was not running');
      return;
    }
    say(`stopping watcher pid ${pid}; it first lets an attempt in progress end`);
    await host.stop(pid);
    say('watcher stopped');
  };

  return {
    running,

    // Two watchers would race for the same requests, and the one the ship lock refuses leaves it to wait a minute.
    refuseSecond(pid: number) {
      const other = running();
      if (other !== undefined && other !== pid) {
        throw new Error(`a watcher is running already, pid ${other}, log ${log}; harness gateway down stops it`);
      }
    },

    up(quiet = false) {
      const pid = running();
      if (pid !== undefined) {
        if (!quiet) say(`watcher already running, pid ${pid}`);
        return;
      }
      mkdirSync(home, { recursive: true });
      const started = host.spawnWatcher(log);
      writeFileSync(pidFile, `${started}\n`);
      say(`watcher running, pid ${started}, log ${log}; it ${shipping(home)}`);
    },

    async down() {
      await stopRunning();
      rmSync(pidFile, { force: true });
    },

    status(): string {
      const pid = running();
      return pid === undefined ? 'watcher not running' : `watcher running, pid ${pid}, log ${log}; it ${shipping(home)}`;
    },
  };
};
