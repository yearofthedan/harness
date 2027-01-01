import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { docker } from './runtime.ts';
import { commandsOf } from '../processes/shell.ts';
import type { Run } from '../../ports/process.ts';

describe('ensureProxy', () => {
  const machine = (runningImage: string) => {
    const calls: string[] = [];
    const run: Run = (_command, args) => {
      calls.push(args.join(' '));
      if (args[0] === 'container' && args.includes('{{.Image}}')) return Buffer.from(`${runningImage}\n`);
      if (args[0] === 'image') return Buffer.from('sha256:new\n');
      return Buffer.alloc(0);
    };
    return { calls, runtime: docker(commandsOf(run)) };
  };

  it('keeps a proxy that runs the current image', () => {
    const { calls, runtime } = machine('sha256:new');
    runtime.ensureProxy('harness-proxy', { hosts: '/reach/hosts', log: '/reach/log' });
    assert.equal(calls.some((call) => call.startsWith('run ')), false);
  });

  it('replaces a proxy built from an older image', () => {
    const { calls, runtime } = machine('sha256:old');
    runtime.ensureProxy('harness-proxy', { hosts: '/reach/hosts', log: '/reach/log' });
    assert.ok(calls.includes('rm -f harness-proxy'));
    const run = calls.find((call) => call.startsWith('run -d --name harness-proxy ')) ?? '';
    for (const part of ['--cap-drop ALL', '--user ', '--memory 256m', '--log-opt max-size=10m', '-v /reach/hosts:/reach:ro -v /reach/log:/log ']) assert.ok(run.includes(part), part);
  });
});

describe('startGateway', () => {
  it('sets the container HOME on the command line and passes only secrets through the docker process env', () => {
    const calls: { args: string[]; env?: NodeJS.ProcessEnv }[] = [];
    const run: Run = (_command, args, options = {}) => {
      calls.push({ args, env: options.env });
      return Buffer.alloc(0);
    };
    docker(commandsOf(run)).startGateway({
      name: 'harness-gateway', image: 'harness-worker:abc', user: '501:20', version: 'sha256:x+omp-1-bun-2', argv: ['omp', 'auth-gateway', 'serve'],
      env: { HOME: '/tmp', OMP_AUTH_BROKER_URL: 'http://host.lima.internal:8765' },
      secrets: { OMP_AUTH_BROKER_TOKEN: 'secret' }, mounts: ['/home/me/.harness/gateway:/gateway:ro'],
    });
    const [first] = calls;
    assert.deepEqual(first?.args, ['run', '-d', '--name', 'harness-gateway', '--restart', 'unless-stopped', '--user', '501:20',
      '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--init', '--label', 'harness.version=sha256:x+omp-1-bun-2',
      '-e', 'HOME=/tmp', '-e', 'OMP_AUTH_BROKER_URL=http://host.lima.internal:8765', '-e', 'OMP_AUTH_BROKER_TOKEN',
      '-v', 'harness-tools:/opt/tools:ro', '-v', '/home/me/.harness/gateway:/gateway:ro', 'harness-worker:abc', 'omp', 'auth-gateway', 'serve']);
    assert.equal(first?.env?.OMP_AUTH_BROKER_TOKEN, 'secret');
    assert.equal(first?.env?.HOME, process.env.HOME);
    assert.ok(!first?.args.includes('secret'));
  });
});

describe('startWorker and startRunner', () => {
  const runs = () => {
    const calls: string[][] = [];
    const run: Run = (_command, args) => {
      calls.push(args);
      return Buffer.alloc(0);
    };
    return { calls, runtime: docker(commandsOf(run)) };
  };
  const volumes = (args: string[] = []) => args.flatMap((arg, i) => (args[i - 1] === '-v' ? [arg] : []));

  it('gives a worker the tools, the shared package caches and the mounts it is given', () => {
    const { calls, runtime } = runs();
    runtime.startWorker('harness-repo-a', 'repo/a', 'harness-worker:abc', ['/mirrors/repo.git:/mirror:ro']);
    assert.deepEqual(volumes(calls.at(-1)), ['harness-repo-a:/work', 'harness-tools:/opt/tools:ro', 'harness-pnpm-store:/pnpm-store',
      'harness-pnpm-cache:/pnpm-cache', 'harness-corepack:/corepack', '/mirrors/repo.git:/mirror:ro']);
  });

  it('gives a verify runner the shared package caches', () => {
    const { calls, runtime } = runs();
    runtime.startRunner('harness-verify-repo-a', 'harness-worker:abc');
    assert.deepEqual(volumes(calls.at(-1)), ['harness-pnpm-store:/pnpm-store', 'harness-pnpm-cache:/pnpm-cache', 'harness-corepack:/corepack']);
  });

  it('limits the memory of a worker and a verify runner, so that one cannot starve the others', () => {
    const { calls, runtime } = runs();
    runtime.startWorker('harness-repo-a', 'repo/a', 'harness-worker:abc', []);
    const worker = calls.at(-1)?.join(' ') ?? '';
    runtime.startRunner('harness-verify-repo-a', 'harness-worker:abc');
    const runner = calls.at(-1)?.join(' ') ?? '';
    for (const args of [worker, runner]) assert.match(args, / --memory 5g .*harness-worker:abc sleep infinity$/);
  });
});

describe('attach', () => {
  const attachKilled = (isTTY: boolean) => {
    const written: string[] = [];
    const run: Run = () => {
      throw new Error('docker exec -it harness-repo-a tmux attach -t omp exited with 137');
    };
    const runtime = docker(commandsOf(run), { isTTY, write: (text) => written.push(text) });
    assert.throws(() => runtime.attach('harness-repo-a'), /exited with 137/);
    return written.join('');
  };

  it('turns off the mouse, focus and paste modes tmux set when tmux is killed with its container', () => {
    const written = attachKilled(true);
    for (const mode of [1000, 1002, 1003, 1006, 1004, 2004]) assert.ok(written.includes(`\x1b[?${mode}l`), `mode ${mode}`);
    assert.ok(written.includes('\x1b[?25h'));
  });

  it('writes nothing when its output is not a terminal', () => {
    assert.equal(attachKilled(false), '');
  });
});
