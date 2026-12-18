import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { watchControl } from './watcher-control.ts';

describe('watchControl', () => {
  it('starts the watcher once, records its pid, and stops it', async () => {
    const home = mkdtempSync(join(tmpdir(), 'harness-watcher-control-'));
    const live = new Set<number>();
    const said: string[] = [];
    const control = watchControl(home, {
      spawnWatcher: () => {
        live.add(42);
        return 42;
      },
      isWatcher: (pid) => live.has(pid),
      stop: async (pid) => {
        live.delete(pid);
      },
    }, (line) => said.push(line));
    assert.equal(control.status(), 'watcher not running');
    control.up();
    control.up(true);
    assert.equal(readFileSync(join(home, 'watch.pid'), 'utf8'), '42\n');
    assert.match(control.status(), /^watcher running, pid 42, .*ships the repos .*auto-ship lists, and it lists none$/);
    await control.down();
    assert.equal(control.status(), 'watcher not running');
    assert.equal(said.filter((line) => line.startsWith('watcher running')).length, 1);
  });

  it('refuses a second watcher while one runs', () => {
    const home = mkdtempSync(join(tmpdir(), 'harness-watcher-control-'));
    const control = watchControl(home, { spawnWatcher: () => 42, isWatcher: (pid) => pid === 42, stop: async () => {} }, () => {});
    control.refuseSecond(7);
    control.up();
    control.refuseSecond(42);
    assert.throws(() => control.refuseSecond(7), /^Error: a watcher is running already, pid 42, .*harness gateway down stops it$/);
  });
});
