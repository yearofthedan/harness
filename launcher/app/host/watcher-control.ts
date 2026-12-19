import type { AutoShipList } from '../../ports/auto-ship.ts';
import type { WatchHost } from '../../ports/watcher.ts';

export const autoShipSummary = (list: AutoShipList) => {
  const repos = list.repos();
  return repos.length > 0 ? `ships ${repos.join(', ')}` : `ships the repos ${list.file} lists, and it lists none`;
};

export const watchControl = (host: WatchHost, list: AutoShipList, say: (line: string) => void) => {
  const { log } = host;

  const running = (): number | undefined => {
    const pid = host.pid.recorded();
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
      const started = host.spawnWatcher();
      host.pid.record(started);
      say(`watcher running, pid ${started}, log ${log}; it ${autoShipSummary(list)}`);
    },

    async down() {
      await stopRunning();
      host.pid.forget();
    },

    status(): string {
      const pid = running();
      return pid === undefined ? 'watcher not running' : `watcher running, pid ${pid}, log ${log}; it ${autoShipSummary(list)}`;
    },
  };
};
