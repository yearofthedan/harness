import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { afterFailure, afterShip, alreadyShipped, leaseFor, retriesRefusedPush, type RunRecord, type Ship, shipped, workerState } from './run.ts';

const tools = { omp: '1', bun: '1', ponytail: 'p', snippets: 's', harness: 'h' };
const record: RunRecord = {
  repo: 'warp', change: 'calm-otter', base: 'b0', image: 'i', session: 's', tools, toolHistory: [tools], state: 'running',
};
const ship = (result: Ship['result'], commit: string, target = 'main', head = commit): Ship =>
  ({ at: '2026-12-18T00:00:00Z', head, target, main: 'm', result, commit });

describe('afterFailure', () => {
  it('counts a first failure and keeps the worker running', () => {
    assert.deepEqual(afterFailure(record, 0, 'the check failed', false), { ...record, failures: 1 });
  });

  it('marks the worker stuck on a second failure in a row', () => {
    assert.deepEqual(afterFailure(record, 1, 'the check failed', false),
      { ...record, state: 'stuck', stuck: 'the check failed', failures: 2 });
  });

  it('marks the worker stuck on a conflict at once', () => {
    assert.equal(afterFailure(record, 0, 'conflicts in a.ts', true).state, 'stuck');
  });
});

describe('afterShip', () => {
  it('clears the failures and the stuck reason', () => {
    assert.deepEqual(afterShip({ ...record, state: 'stuck', stuck: 'x', failures: 2 }), { ...record, failures: 0 });
  });
});

describe('retriesRefusedPush', () => {
  it('retries once when main refuses a first push', () => {
    assert.equal(retriesRefusedPush(0, undefined), true);
    assert.equal(retriesRefusedPush(1, undefined), false);
  });

  it('never retries a refused branch push', () => {
    assert.equal(retriesRefusedPush(0, 'topic'), false);
  });
});

describe('leaseFor', () => {
  it('leases a push on the last commit shipped to that target', () => {
    const ships = [ship('shipped', 'c1', 'topic'), ship('failed', 'c2', 'topic'), ship('shipped', 'c3')];
    assert.equal(leaseFor(ships, 'topic'), 'c1');
    assert.equal(leaseFor(ships, 'other'), '');
  });
});

describe('alreadyShipped', () => {
  it('holds for the base and for a head that was shipped', () => {
    assert.equal(alreadyShipped(record, [], 'b0'), true);
    assert.equal(alreadyShipped(record, [ship('shipped', 'c1')], 'c1'), true);
    assert.equal(alreadyShipped(record, [ship('failed', 'c1')], 'c1'), false);
  });
});

describe('workerState', () => {
  it('reads stuck from the record, and the rest from the container', () => {
    assert.equal(workerState({ ...record, state: 'stuck' }, { state: 'running' }), 'stuck');
    assert.equal(workerState(record), 'missing');
    assert.equal(workerState(record, { state: 'exited' }), 'stopped');
    assert.equal(workerState(record, { state: 'running' }), 'running');
  });
});

describe('shipped', () => {
  it('counts the ships and names the last', () => {
    assert.equal(shipped([]), '0 ships');
    assert.equal(shipped([ship('shipped', 'abcdef123'), ship('failed', 'x')]), '1 ship, last abcdef1 to main at 2026-12-18T00:00:00Z');
  });
});
