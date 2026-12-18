import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { docker, dockerMissing, dockerProblem, dockerStopped } from './runtime.ts';
import type { Run } from './ports/process.ts';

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

describe('startGateway', () => {
  it('sets the container HOME on the command line and passes only secrets through the docker process env', () => {
    const calls: { args: string[]; env?: NodeJS.ProcessEnv }[] = [];
    const run: Run = (_command, args, options = {}) => {
      calls.push({ args, env: options.env });
      return Buffer.alloc(0);
    };
    docker(run).startGateway({
      image: 'harness-worker:abc', user: '501:20', version: 'sha256:x+omp-1-bun-2', argv: ['omp', 'auth-gateway', 'serve'],
      env: { HOME: '/tmp', OMP_AUTH_BROKER_URL: 'http://host.lima.internal:8765' },
      secrets: { OMP_AUTH_BROKER_TOKEN: 'secret' }, mounts: ['harness-tools:/opt/tools:ro'],
    });
    const [first] = calls;
    assert.deepEqual(first?.args, ['run', '-d', '--name', 'harness-gateway', '--restart', 'unless-stopped', '--user', '501:20',
      '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--init', '--label', 'harness.version=sha256:x+omp-1-bun-2',
      '-e', 'HOME=/tmp', '-e', 'OMP_AUTH_BROKER_URL=http://host.lima.internal:8765', '-e', 'OMP_AUTH_BROKER_TOKEN',
      '-v', 'harness-tools:/opt/tools:ro', 'harness-worker:abc', 'omp', 'auth-gateway', 'serve']);
    assert.equal(first?.env?.OMP_AUTH_BROKER_TOKEN, 'secret');
    assert.equal(first?.env?.HOME, process.env.HOME);
    assert.ok(!first?.args.includes('secret'));
  });
});
