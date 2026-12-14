import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { describe, it } from 'node:test';

const harness = (...args: string[]) =>
  spawnSync(process.execPath, [join(import.meta.dirname, 'cli.ts'), ...args], { encoding: 'utf8' });

describe('cli', () => {
  it('prints its usage for --help, -h and help', () => {
    for (const ask of [['--help'], ['-h'], ['help']]) {
      const { status, stdout } = harness(...ask);
      assert.equal(status, 0);
      assert.match(stdout, /^usage: harness/);
    }
  });

  it('names an unknown option and prints its usage', () => {
    const { status, stderr } = harness('--bogus');
    assert.equal(status, 2);
    assert.match(stderr, /Unknown option '--bogus'/);
    assert.match(stderr, /usage: harness/);
    assert.doesNotMatch(stderr, /at parseArgs/);
  });

  it('prints its usage when given no command', () => {
    const { status, stderr } = harness();
    assert.equal(status, 2);
    assert.match(stderr, /usage: harness/);
  });
});
