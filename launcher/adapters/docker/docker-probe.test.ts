import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { dockerMissing, dockerProblem, dockerStopped } from './docker-probe.ts';
import type { Run } from '../../ports/process.ts';

const failing = (error: Error): Run => () => {
  throw error;
};

describe('dockerProblem', () => {
  it('finds none when docker info succeeds', () => {
    assert.equal(dockerProblem(() => Buffer.alloc(0)), undefined);
  });

  it('names the install when the docker CLI is missing', () => {
    assert.equal(dockerProblem(failing(Object.assign(new Error('spawn docker ENOENT'), { code: 'ENOENT' }))), dockerMissing);
  });

  it('says to start a runtime when docker info fails', () => {
    assert.equal(dockerProblem(failing(new Error('docker info exited with 1'))), dockerStopped);
  });
});
