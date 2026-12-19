import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { pidFile } from './pid-file.ts';

describe('pidFile', () => {
  it('records a pid, reads it back and forgets it', () => {
    const pids = pidFile(join(mkdtempSync(join(tmpdir(), 'harness-pid-')), 'home', 'broker.pid'));
    assert.equal(pids.recorded(), undefined);
    pids.record(42);
    assert.equal(pids.recorded(), 42);
    pids.forget();
    assert.equal(pids.recorded(), undefined);
  });

  it('reads a file that holds no number as no pid', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'harness-pid-')), 'watch.pid');
    writeFileSync(file, 'not a pid\n');
    assert.equal(pidFile(file).recorded(), undefined);
  });
});
