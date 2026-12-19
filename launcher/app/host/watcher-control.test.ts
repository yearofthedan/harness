import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { AutoShipList } from '../../ports/auto-ship.ts';
import type { PidRecord } from '../../ports/process.ts';
import type { WatchHost } from '../../ports/watcher.ts';
import { watchControl } from './watcher-control.ts';

const pidRecord = (): PidRecord => {
  let pid: number | undefined;
  return {
    recorded: () => pid,
    record: (next) => {
      pid = next;
    },
    forget: () => {
      pid = undefined;
    },
  };
};

const noRepos: AutoShipList = { repos: () => [], set: () => {}, file: '/home/.harness/auto-ship' };

describe('watchControl', () => {
  it('starts the watcher once, records its pid, and stops it', async () => {
    const live = new Set<number>();
    const said: string[] = [];
    const pid = pidRecord();
    const host: WatchHost = {
      spawnWatcher: () => {
        live.add(42);
        return 42;
      },
      log: '/home/.harness/watch.log',
      pid,
      isWatcher: (running) => live.has(running),
      stop: async (running) => {
        live.delete(running);
      },
    };
    const control = watchControl(host, noRepos, (line) => said.push(line));
    assert.equal(control.status(), 'watcher not running');
    control.up();
    control.up(true);
    assert.equal(pid.recorded(), 42);
    assert.equal(control.status(), 'watcher running, pid 42, log /home/.harness/watch.log; it ships the repos /home/.harness/auto-ship lists, and it lists none');
    await control.down();
    assert.equal(pid.recorded(), undefined);
    assert.equal(control.status(), 'watcher not running');
    assert.equal(said.filter((line) => line.startsWith('watcher running')).length, 1);
  });

  it('refuses a second watcher while one runs', () => {
    const host: WatchHost = { spawnWatcher: () => 42, log: 'watch.log', pid: pidRecord(), isWatcher: (pid) => pid === 42, stop: async () => {} };
    const control = watchControl(host, noRepos, () => {});
    control.refuseSecond(7);
    control.up();
    control.refuseSecond(42);
    assert.throws(() => control.refuseSecond(7), /^Error: a watcher is running already, pid 42, .*harness gateway down stops it$/);
  });

  it('names the repos it ships', () => {
    const host: WatchHost = { spawnWatcher: () => 42, log: 'watch.log', pid: pidRecord(), isWatcher: (pid) => pid === 42, stop: async () => {} };
    const control = watchControl(host, { ...noRepos, repos: () => ['warp', 'snippets'] }, () => {});
    control.up();
    assert.match(control.status(), /it ships warp, snippets$/);
  });
});
