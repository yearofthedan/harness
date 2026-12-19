import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { clearRequestLog, requestOutput, shipRequests, writeAnswer } from './requests.ts';

describe('shipRequests and requestOutput', () => {
  const run = () => {
    const dir = mkdtempSync(join(tmpdir(), 'harness-run-'));
    mkdirSync(join(dir, 'out'));
    mkdirSync(join(dir, 'in'));
    return dir;
  };

  it('lists the newest first, each with its answer once there is one', () => {
    const dir = run();
    writeFileSync(join(dir, 'out', '1.json'), '{"done":false}\n');
    writeFileSync(join(dir, 'out', '2.json'), '{"done":true}\n');
    writeFileSync(join(dir, 'out', '2.bundle'), '');
    writeAnswer(join(dir, 'in'), 1, { result: 'shipped', commit: 'abcdef12' });
    assert.deepEqual(shipRequests(dir).map(({ n, done, answer }) => ({ n, done, answer })), [
      { n: 2, done: true, answer: undefined },
      { n: 1, done: false, answer: { result: 'shipped', commit: 'abcdef12' } },
    ]);
  });

  it('gives the last 64 KiB of what `harness ship` printed, and nothing before it starts', () => {
    const dir = run();
    assert.equal(requestOutput(dir, 1), undefined);
    writeFileSync(join(dir, 'in', '1.log'), `${'x'.repeat(70 * 1024)}end\n`);
    const output = requestOutput(dir, 1) ?? '';
    assert.equal(output.length, 64 * 1024);
    assert.match(output, /end\n$/);
  });
});

describe('clearRequestLog', () => {
  it('removes the log of an earlier attempt and names where the next one goes', () => {
    const dir = mkdtempSync(join(tmpdir(), 'harness-run-'));
    mkdirSync(join(dir, 'in'));
    writeFileSync(join(dir, 'in', '3.log'), 'earlier attempt\n');
    const log = clearRequestLog(dir, 3);
    assert.equal(log, join(dir, 'in', '3.log'));
    assert.equal(existsSync(log), false);
    assert.equal(requestOutput(dir, 3), undefined);
  });
});
