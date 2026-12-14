import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { activities, record } from './activity.ts';

describe('activity', () => {
  it('records a command, the lines it says and how it ended, newest first', () => {
    const home = mkdtempSync(join(tmpdir(), 'harness-activity-'));
    let clock = 1000;
    const first = record(home, ['start'], () => clock);
    first.say('… cloning');
    clock = 2000;
    const second = record(home, ['refresh', 'a'], () => clock);
    first.done(0);
    first.done(1);
    const [newest, oldest] = activities(home);
    assert.deepEqual(newest?.argv, ['refresh', 'a']);
    assert.equal(newest?.exit, undefined);
    assert.deepEqual(oldest?.lines, [{ at: 1000, text: '… cloning' }]);
    assert.equal(oldest?.exit, 0);
    second.done(2);
  });

  it('keeps the 30 newest', () => {
    const home = mkdtempSync(join(tmpdir(), 'harness-activity-'));
    let clock = 0;
    for (let index = 0; index < 35; index += 1) {
      clock += 1;
      record(home, [String(index)], () => clock);
    }
    const kept = activities(home);
    assert.equal(kept.length, 30);
    assert.deepEqual(kept[0]?.argv, ['34']);
  });
});
