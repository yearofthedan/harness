import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { docker, dockerMissing, dockerProblem, dockerStopped } from './runtime.ts';
import type { Run } from './shell.ts';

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

describe('ensureProxy', () => {
  const machine = (runningImage: string) => {
    const calls: string[] = [];
    const run: Run = (_command, args) => {
      calls.push(args.join(' '));
      if (args[0] === 'container' && args.includes('{{.Image}}')) return Buffer.from(`${runningImage}\n`);
      if (args[0] === 'image') return Buffer.from('sha256:new\n');
      return Buffer.alloc(0);
    };
    return { calls, runtime: docker(run) };
  };

  it('keeps a proxy that runs the current image', () => {
    const { calls, runtime } = machine('sha256:new');
    runtime.ensureProxy('harness-proxy');
    assert.equal(calls.some((call) => call.startsWith('run ')), false);
  });

  it('replaces a proxy built from an older image', () => {
    const { calls, runtime } = machine('sha256:old');
    runtime.ensureProxy('harness-proxy');
    assert.ok(calls.includes('rm -f harness-proxy'));
    assert.ok(calls.some((call) => call.startsWith('run -d --name harness-proxy')));
  });
});
