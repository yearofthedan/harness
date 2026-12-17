import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { admitted } from './clients.ts';
import { harness, type Identity, parse, repoSource } from './harness.ts';
import type { Command } from './environment.ts';
import type { Forward, Runtime } from './runtime.ts';
import { run, text } from './shell.ts';

const identity = {
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.com',
};
Object.assign(process.env, identity);

const git = (cwd: string, ...args: string[]) => text(run('git', args, { cwd }));

const origin = (root: string): string => {
  const work = join(root, 'origin-work');
  mkdirSync(work);
  git(work, 'init', '--quiet', '--initial-branch', 'main');
  writeFileSync(join(work, 'notes.md'), 'one\n');
  writeFileSync(join(work, 'do'), '#!/bin/sh\ngrep -qv broken notes.md\n');
  chmodSync(join(work, 'do'), 0o755);
  git(work, 'add', '.');
  git(work, 'commit', '--quiet', '-m', 'first');
  const bare = join(root, 'origin.git');
  git(root, 'clone', '--quiet', '--bare', work, bare);
  return bare;
};

type LocalRuntime = Runtime & {
  containers: Map<string, string>; mounts: Map<string, string[]>; installs: string[][]; sessions: string[][]; gateway: string;
  image: string; killed: Set<string>; stopped: Set<string>; attached: string[]; images: Map<string, string>;
  relays: Map<string, Forward[]>; ran: string[][]; taken: Set<number>;
};

const omp = { report: '' };

const localRuntime = (root: string): LocalRuntime => {
  const containers = new Map<string, string>();
  const sessions: string[][] = [];
  const ran: string[][] = [];
  const images = new Map<string, string>();
  const relays = new Map<string, Forward[]>();
  const taken = new Set<number>();
  const inside = (container: string, argv: string[], input?: Buffer | string) => {
    const dir = containers.get(container);
    if (!dir) throw new Error(`no container ${container}`);
    const work = join(dir, 'work');
    const [command = '', ...args] = argv.map((arg) => arg.replace(/^\/work$/, work));
    if (command === 'harness-session') {
      sessions.push(args);
      return Buffer.alloc(0);
    }
    if (command === 'harness-omp-alive') return Buffer.from(omp.report);
    if (command === 'harness-ports') {
      ran.push(argv);
      return Buffer.alloc(0);
    }
    if (command === 'harness-verify') return run('sh', ['-c', './do check'], { cwd: work });
    const env = { ...process.env, HOME: join(dir, 'home') };
    const result = spawnSync(command, args, { input, env, cwd: work, maxBuffer: 2 ** 30 });
    if (result.status !== 0) throw new Error(`${argv.join(' ')} failed: ${result.stderr}`);
    return result.stdout;
  };
  const create = (container: string) => {
    const dir = join(root, 'containers', container);
    mkdirSync(join(dir, 'work'), { recursive: true });
    mkdirSync(join(dir, 'home'), { recursive: true });
    containers.set(container, dir);
  };
  const mounts = new Map<string, string[]>();
  const changes = new Map<string, string>();
  const killed = new Set<string>();
  const stopped = new Set<string>();
  const state = (container: string) => stopped.has(container) ? 'exited' : 'running';
  return {
    containers,
    mounts,
    images,
    relays,
    ran,
    taken,
    killed,
    stopped,
    attached: [] as string[],
    installs: [] as string[][],
    sessions,
    gateway: 'running',
    ensureProxy: () => 'kept' as const,
    startGateway() {},
    state(container) {
      return container === 'harness-gateway' ? this.gateway : containers.has(container) ? state(container) : undefined;
    },
    installTools(_image, argv) {
      this.installs.push(argv);
    },
    startWorker(container, change, image, given) {
      create(container);
      images.set(container, image);
      changes.set(container, change);
      mounts.set(container, given);
    },
    startRunner(container, image) {
      create(container);
      images.set(container, image);
    },
    startRelays(change, _worker, ports) {
      this.removeRelays(change);
      const published = ports.map(({ port, host }) => {
        let offered = host;
        while (taken.has(offered)) offered += 1;
        taken.add(offered);
        return { port, host: offered };
      });
      relays.set(change, published);
      return published;
    },
    removeRelays(change) {
      for (const { host } of relays.get(change) ?? []) taken.delete(host);
      relays.delete(change);
    },
    start(container) {
      stopped.delete(container);
      killed.delete(container);
    },
    exec: inside,
    stream(container, argv) {
      if (argv[0] === 'sh') ran.push([container, ...argv]);
      inside(container, argv);
    },
    passes(container, argv) {
      if (argv[0] === 'sh') ran.push([container, ...argv]);
      try {
        inside(container, argv);
        return true;
      } catch {
        return false;
      }
    },
    attach(container) {
      this.attached.push(container);
    },
    remove(container, options = {}) {
      const dir = containers.get(container);
      if (dir) rmSync(options.keepVolume ? join(dir, 'home') : dir, { recursive: true, force: true });
      containers.delete(container);
    },
    list() {
      return [...containers.keys()].map((name) => ({ change: changes.get(name) ?? name, state: state(name), oomKilled: killed.has(name) }));
    },
    image: 'sha256:image',
    imageId(ref) {
      return ref.startsWith('harness-worker-') ? `${this.image}-${ref}` : this.image;
    },
    ensureImage: () => false,
    hasImage: () => true,
    label: () => undefined,
    uid: () => '1000',
  };
};

const machine = (answers: boolean[] = []) => {
  const author: { current: Identity | undefined } = { current: { name: 'Dan', email: 'dan@example.com' } };
  const root = mkdtempSync(join(tmpdir(), 'harness-test-'));
  const remote = origin(root);
  const runtime = localRuntime(root);
  const said: string[] = [];
  const home = join(root, 'home');
  const current = { omp: '19.5.0', bun: '1.4.5', ponytail: 'abc1234def', snippets: 'fed4321cba' };
  const plugin = join(root, 'ponytail');
  mkdirSync(plugin);
  writeFileSync(join(plugin, 'marketplace.json'), '{}');
  const environment = {
    forwardPorts: [] as number[], postCreate: ['true'] as Command[], built: [] as string[], layer: 'layer1',
    refusal: undefined as string | undefined,
  };
  const h = harness({
    run,
    environment: {
      check: () => {
        if (environment.refusal !== undefined) throw new Error(environment.refusal);
        return { forwardPorts: environment.forwardPorts, postCreate: environment.postCreate };
      },
      build: (workspace, repo, checked) => {
        environment.built.push(readFileSync(join(workspace, 'notes.md'), 'utf8'));
        return { image: `harness-worker-${repo}:env`, ...checked };
      },
    },
    get layer() {
      return environment.layer;
    },
    tools: () => ({ ...current }),
    archive: () => run('tar', ['-c', '-C', plugin, '.']),
    settings: () => 'theme:\n  dark: titanium\n',
    identity: () => author.current,
    runtime,
    home,
    models: ['anthropic/*', 'openrouter/*', 'anthropic/claude-x'],
    workerImage: 'worker',
    proxyImage: 'proxy',
    confirm: () => answers.shift() ?? false,
    say: (line) => said.push(line),
  });
  const work = (change: string) => join(runtime.containers.get(`harness-repo-${change}`) ?? '', 'work');
  const commit = (change: string, content: string) => {
    writeFileSync(join(work(change), 'notes.md'), content);
    git(work(change), 'commit', '--quiet', '-am', `edit for ${change}`);
  };
  return {
    root, remote, runtime, said, home, h, work, commit, current, author, environment, clients: join(home, 'gateway', 'clients.json'),
  };
};

describe('repoSource', () => {
  const noOrigin = () => {
    throw new Error('no origin');
  };

  it('takes the repo, and where to clone it, from the checkout it runs in', () => {
    assert.deepEqual(repoSource(undefined, () => 'git@github.com:yearofthedan/Working-Title.git'),
      { repo: 'working-title', from: 'git@github.com:yearofthedan/Working-Title.git' });
  });

  it('clones <owner>/<repo> from GitHub', () => {
    assert.deepEqual(repoSource('yearofthedan/working-title', noOrigin),
      { repo: 'working-title', from: 'https://github.com/yearofthedan/working-title.git' });
  });

  it('takes a bare repo name as one it has mirrored', () => {
    assert.deepEqual(repoSource('warp', noOrigin), { repo: 'warp' });
  });

  it('asks for a repo outside a checkout', () => {
    assert.throws(() => repoSource(undefined, noOrigin), /inside a checkout with an origin remote, or name one/);
  });
});

describe('parse', () => {
  it('splits a change id into its repo and change', () => {
    assert.deepEqual(parse('warp/fix-export-surface'), { repo: 'warp', change: 'fix-export-surface' });
  });

  it('refuses an id that is not <repo>/<change>', () => {
    for (const id of ['warp', 'warp/a/b', 'Warp/x', '../x/y', 'warp/']) assert.throws(() => parse(id), /not a change/);
  });
});

describe('start', () => {
  it('gives each change its own checkout at the base commit, and its own token', () => {
    const { h, remote, work, clients } = machine();
    h.start({ repo: 'repo' }, { from: remote, name: 'a' });
    h.start({ repo: 'repo' }, { name: 'b' });
    assert.equal(git(work('a'), 'branch', '--show-current'), 'a');
    assert.equal(git(work('b'), 'branch', '--show-current'), 'b');
    assert.equal(git(work('a'), 'rev-parse', 'HEAD'), git(work('b'), 'rev-parse', 'HEAD'));
    assert.equal(git(work('a'), 'remote', 'get-url', 'origin'), '/mirror');
    assert.deepEqual(admitted(clients), ['harness-repo-a', 'harness-repo-b']);
  });

  it("mounts only the repo's own mirror, read-only, at /mirror", () => {
    const { h, remote, runtime, home } = machine();
    h.start({ repo: 'repo' }, { from: remote, name: 'a' });
    assert.ok(runtime.mounts.get('harness-repo-a')?.includes(`${join(home, 'mirrors', 'repo.git')}:/mirror:ro`));
  });

  it('writes the worker its own gateway token, kept only as a digest on the host', () => {
    const { h, remote, runtime, clients } = machine();
    h.start({ repo: 'repo' }, { from: remote, name: 'a' });
    const models = readFileSync(join(runtime.containers.get('harness-repo-a') ?? '', 'home/.omp/agent/models.yml'), 'utf8');
    const token = /apiKey: (\S+)/.exec(models)?.[1] ?? '';
    assert.notEqual(token, '');
    assert.ok(!readFileSync(clients, 'utf8').includes(token));
    assert.match(models, /baseUrl: http:\/\/harness-gateway:4000/);
  });

  it('writes your worker omp settings as the worker\'s own config', () => {
    const { h, remote, runtime } = machine();
    h.start({ repo: 'repo' }, { from: remote, name: 'a' });
    const config = readFileSync(join(runtime.containers.get('harness-repo-a') ?? '', 'home/.omp/agent/config.yml'), 'utf8');
    assert.equal(config, 'theme:\n  dark: titanium\n');
  });

  it('routes each granted provider through the gateway under its own name', () => {
    const { h, remote, runtime } = machine();
    h.start({ repo: 'repo' }, { from: remote, name: 'a' });
    const models = readFileSync(join(runtime.containers.get('harness-repo-a') ?? '', 'home/.omp/agent/models.yml'), 'utf8');
    assert.deepEqual([...models.matchAll(/^ {2}(\S+):$/gm)].map((match) => match[1]), ['anthropic', 'openrouter']);
    assert.equal([...models.matchAll(/transport: pi-native/g)].length, 2);
  });

  it('refuses to start a worker while the gateway is down', () => {
    const { h, remote, runtime, home } = machine();
    runtime.gateway = 'exited';
    assert.throws(() => h.start({ repo: 'repo' }, { from: remote, name: 'a' }), /harness gateway up/);
    assert.equal(existsSync(join(home, 'runs/repo/a')), false);
  });

  it('installs the configured omp and Bun, starts omp on them, and records the tools it used', () => {
    const { h, remote, runtime, home } = machine();
    h.start({ repo: 'repo' }, { from: remote, name: 'a' });
    assert.deepEqual(runtime.installs, [['harness-tools', '1.4.5', '19.5.0']]);
    assert.equal(runtime.sessions[0]?.[1], 'omp-19.5.0-bun-1.4.5');
    const record = JSON.parse(readFileSync(join(home, 'runs/repo/a/run.json'), 'utf8'));
    assert.deepEqual(record.tools, { omp: '19.5.0', bun: '1.4.5', ponytail: 'abc1234def', snippets: 'fed4321cba' });
  });

  it('puts the configured Ponytail and snippets into the worker', () => {
    const { h, remote, runtime } = machine();
    h.start({ repo: 'repo' }, { from: remote, name: 'a' });
    const home = join(runtime.containers.get('harness-repo-a') ?? '', 'home');
    assert.ok(existsSync(join(home, 'ponytail/marketplace.json')));
    assert.ok(existsSync(join(home, 'snippets/marketplace.json')));
  });

  it('needs --from the first time it meets a repo', () => {
    const { h } = machine();
    assert.throws(() => h.start({ repo: 'repo' }, { name: 'a' }), /--from <git url>/);
  });

  it('reports what omp printed when it exits right after starting, and keeps the worker to inspect', () => {
    const { h, remote, runtime, home } = machine();
    omp.report = 'Error: no model available\nomp exited with status 1';
    try {
      assert.throws(() => h.start({ repo: 'repo' }, { from: remote, name: 'a' }),
        /omp exited in repo\/a right after it started:\nError: no model available\nomp exited with status 1\n.*harness attach repo\/a/s);
    } finally {
      omp.report = '';
    }
    assert.ok(runtime.containers.has('harness-repo-a'));
    assert.ok(existsSync(join(home, 'runs/repo/a/run.json')));
  });

  it('says each step as it starts', () => {
    const { h, remote, said } = machine();
    h.start({ repo: 'repo' }, { from: remote, name: 'a' });
    assert.deepEqual(said.filter((line) => line.startsWith('…')).map((line) => line.replace(/[0-9a-f]{7}$/, '<base>')), [
      '… cloning the mirror of repo',
      '… resolving omp, Bun, Ponytail and snippets versions',
      '… building the environment of repo at <base>',
      '… starting worker harness-repo-a at <base>',
      '… the worker commits as Dan <dan@example.com>',
      '… postCreateCommand: true',
      '… omp 19.5.0 and bun 1.4.5 (installed once per version pair)',
      '… Ponytail and snippets plugins, then omp in tmux',
      '… checking omp stays up',
    ]);
  });

  it('names a change when it is not given one, and finds it by that name alone', () => {
    const { h, remote } = machine();
    const id = h.start({ repo: 'repo' }, { from: remote });
    const [repo, change = ''] = id.split('/');
    assert.equal(repo, 'repo');
    assert.match(change, /^[a-z]+-[a-z]+$/);
    assert.notEqual(h.start({ repo: 'repo' }), id);
    assert.ok(h.list().some((line) => line.startsWith(`${id}\t`)));
    h.refresh(change);
    assert.throws(() => h.refresh(''), /name a change/);
    assert.throws(() => h.refresh('no-such'), /no change called no-such/);
  });

  it('asks for the repo when two repos have a change of the same name', () => {
    const { h, remote } = machine();
    h.start({ repo: 'repo' }, { from: remote, name: 'a' });
    h.start({ repo: 'other' }, { from: remote, name: 'a' });
    assert.throws(() => h.attach('a'), /a names a change in .* write <repo>\/a/);
  });

  it('refuses a change that already exists', () => {
    const { h, remote } = machine();
    h.start({ repo: 'repo' }, { from: remote, name: 'a' });
    assert.throws(() => h.start({ repo: 'repo' }, { name: 'a' }), /already exists/);
  });
});

describe('refresh', () => {
  it('moves a running worker to the latest tools and resumes the same omp session', () => {
    const { h, remote, runtime, home, current, work, clients } = machine();
    h.start({ repo: 'repo' }, { from: remote, name: 'a' });
    writeFileSync(join(work('a'), 'notes.md'), 'unsaved\n');
    const token = readFileSync(clients, 'utf8');
    current.omp = '19.6.0';
    h.refresh('repo/a');
    assert.deepEqual(runtime.installs.at(-1), ['harness-tools', '1.4.5', '19.6.0']);
    assert.equal(runtime.sessions[1]?.[0], runtime.sessions[0]?.[0]);
    assert.equal(runtime.sessions[1]?.[1], 'omp-19.6.0-bun-1.4.5');
    assert.equal(readFileSync(join(work('a'), 'notes.md'), 'utf8'), 'unsaved\n');
    assert.equal(readFileSync(clients, 'utf8'), token);
    const record = JSON.parse(readFileSync(join(home, 'runs/repo/a/run.json'), 'utf8'));
    assert.equal(record.tools.omp, '19.6.0');
    assert.deepEqual(record.toolHistory.map((tools: { omp: string }) => tools.omp), ['19.5.0', '19.6.0']);
  });

  it("fetches the repo's mirror, so it holds the upstream main", () => {
    const { h, remote, root, home } = machine();
    h.start({ repo: 'repo' }, { from: remote, name: 'a' });
    const upstream = join(root, 'origin-work');
    writeFileSync(join(upstream, 'notes.md'), 'two\n');
    git(upstream, 'commit', '--quiet', '-am', 'second');
    git(upstream, 'push', '--quiet', remote, 'main');
    h.refresh('repo/a');
    assert.equal(git(join(home, 'mirrors', 'repo.git'), 'rev-parse', 'main'), git(upstream, 'rev-parse', 'HEAD'));
  });

  it('refuses a worker that has finished', () => {
    const { h, remote, commit } = machine();
    h.start({ repo: 'repo' }, { from: remote, name: 'a' });
    commit('a', 'two\n');
    h.finish('repo/a', { yes: true });
    assert.throws(() => h.refresh('repo/a'), /only a running worker refreshes/);
  });
});

describe('finish', () => {
  it('says where a finished change was exported to', () => {
    const { h, remote, commit, home, said } = machine();
    h.start({ repo: 'repo' }, { from: remote, name: 'a' });
    commit('a', 'two\n');
    h.finish('repo/a', { yes: true });
    assert.ok(said.includes(`repo/a's export is in ${join(home, 'runs/repo/a')}; no checkout has it until harness publish repo/a or harness ship repo/a`));
  });

  it('refuses while the checkout has uncommitted changes', () => {
    const { h, remote, work } = machine();
    h.start({ repo: 'repo' }, { from: remote, name: 'a' });
    writeFileSync(join(work('a'), 'notes.md'), 'unsaved\n');
    assert.throws(() => h.finish('repo/a', { yes: true }), /uncommitted changes/);
  });

  it('exports the commits, then revokes the token and removes the worker', () => {
    const { h, remote, home, commit, runtime, clients } = machine();
    h.start({ repo: 'repo' }, { from: remote, name: 'a' });
    commit('a', 'two\n');
    h.finish('repo/a', { yes: true });
    assert.ok(existsSync(join(home, 'runs/repo/a/change.bundle')));
    assert.match(readFileSync(join(home, 'runs/repo/a/change.patch'), 'utf8'), /edit for a/);
    assert.deepEqual(admitted(clients), []);
    assert.equal(runtime.containers.size, 0);
  });

  it('keeps the worker and its token when the export is not confirmed', () => {
    const { h, remote, commit, runtime, clients } = machine([false]);
    h.start({ repo: 'repo' }, { from: remote, name: 'a' });
    commit('a', 'two\n');
    h.finish('repo/a');
    assert.deepEqual(admitted(clients), ['harness-repo-a']);
    assert.equal(runtime.containers.size, 1);
  });
});

describe('discard', () => {
  it('revokes the token and removes the worker and its record', () => {
    const { h, remote, home, runtime, clients } = machine();
    h.start({ repo: 'repo' }, { from: remote, name: 'a' });
    h.discard('a');
    assert.deepEqual(admitted(clients), []);
    assert.equal(runtime.containers.size, 0);
    assert.equal(existsSync(join(home, 'runs/repo/a')), false);
    assert.deepEqual(h.list(), []);
  });

  it('asks first when commits were never exported, and keeps the worker on no', () => {
    const { h, remote, commit, runtime, clients } = machine([false]);
    h.start({ repo: 'repo' }, { from: remote, name: 'a' });
    commit('a', 'two\n');
    h.discard('a');
    assert.deepEqual(admitted(clients), ['harness-repo-a']);
    assert.equal(runtime.containers.size, 1);
  });

  it('asks first about a finished change that was never published', () => {
    const { h, remote, home, commit } = machine([false]);
    h.start({ repo: 'repo' }, { from: remote, name: 'a' });
    commit('a', 'two\n');
    h.finish('a', { yes: true });
    h.discard('a');
    assert.ok(existsSync(join(home, 'runs/repo/a/change.bundle')));
    h.discard('a', { yes: true });
    assert.equal(existsSync(join(home, 'runs/repo/a')), false);
  });

  it('drops a change whose container is already gone once confirmed', () => {
    const { h, remote, home, runtime } = machine([true]);
    h.start({ repo: 'repo' }, { from: remote, name: 'a' });
    runtime.containers.clear();
    h.discard('a');
    assert.equal(existsSync(join(home, 'runs/repo/a')), false);
  });
});

describe('verify and publish', () => {
  it('publishes a verified change to main', () => {
    const { h, remote, commit } = machine();
    h.start({ repo: 'repo' }, { from: remote, name: 'a' });
    commit('a', 'two\n');
    h.finish('repo/a', { yes: true });
    assert.equal(h.verify('repo/a'), true);
    h.publish('repo/a');
    assert.equal(git(remote, 'show', 'main:notes.md'), 'two');
  });

  it('refuses to publish a change whose check failed', () => {
    const { h, remote, commit } = machine();
    h.start({ repo: 'repo' }, { from: remote, name: 'a' });
    commit('a', 'broken\n');
    h.finish('repo/a', { yes: true });
    assert.equal(h.verify('repo/a'), false);
    assert.throws(() => h.publish('repo/a'), /no passing verification/);
  });

  it('refuses to publish once main has moved since the verification', () => {
    const { h, remote, commit } = machine();
    h.start({ repo: 'repo' }, { from: remote, name: 'a' });
    h.start({ repo: 'repo' }, { name: 'b' });
    commit('a', 'from a\n');
    h.finish('repo/a', { yes: true });
    assert.equal(h.verify('repo/a'), true);
    commit('b', 'from b\n');
    h.finish('repo/b', { yes: true });
    assert.equal(h.verify('repo/b'), true);
    h.publish('repo/a');
    assert.throws(() => h.publish('repo/b'), /no passing verification on main/);
  });

  it('refuses to verify a change that no longer rebases onto main', () => {
    const { h, remote, commit } = machine();
    h.start({ repo: 'repo' }, { from: remote, name: 'a' });
    h.start({ repo: 'repo' }, { name: 'b' });
    commit('a', 'from a\n');
    commit('b', 'from b\n');
    h.finish('repo/a', { yes: true });
    h.finish('repo/b', { yes: true });
    h.verify('repo/a');
    h.publish('repo/a');
    assert.throws(() => h.verify('repo/b'), /does not rebase cleanly/);
  });

  it('publishes to the branch it is given', () => {
    const { h, remote, commit } = machine();
    h.start({ repo: 'repo' }, { from: remote, name: 'a' });
    commit('a', 'two\n');
    h.finish('repo/a', { yes: true });
    h.verify('repo/a');
    h.publish('repo/a', { branch: '274-fix-thing' });
    assert.equal(git(remote, 'show', '274-fix-thing:notes.md'), 'two');
    assert.equal(git(remote, 'show', 'main:notes.md'), 'one');
  });

  it('offers a branch when the remote refuses the push to main', () => {
    const { h, remote, commit } = machine();
    h.start({ repo: 'repo' }, { from: remote, name: 'a' });
    commit('a', 'two\n');
    h.finish('repo/a', { yes: true });
    h.verify('repo/a');
    writeFileSync(join(remote, 'hooks', 'pre-receive'), '#!/bin/sh\ngrep -q refs/heads/main && exit 1\nexit 0\n');
    chmodSync(join(remote, 'hooks', 'pre-receive'), 0o755);
    assert.throws(() => h.publish('repo/a'), /refused the push to main.*--branch <name>/s);
    assert.equal(git(remote, 'show', 'main:notes.md'), 'one');
  });
});

describe('ship', () => {
  it('exports, verifies, retires and publishes a running change', () => {
    const { h, remote, commit, clients } = machine();
    h.start({ repo: 'repo' }, { from: remote, name: 'a' });
    commit('a', 'two\n');
    assert.equal(h.ship('a'), true);
    assert.equal(git(remote, 'show', 'main:notes.md'), 'two');
    assert.deepEqual(admitted(clients), []);
    assert.match(h.list()[0] ?? '', /\tpublished\t/);
  });

  it('keeps the worker and its token running when the check fails, so its agent can fix it', () => {
    const { h, remote, commit, runtime, clients } = machine();
    h.start({ repo: 'repo' }, { from: remote, name: 'a' });
    commit('a', 'broken\n');
    assert.equal(h.ship('a'), false);
    assert.equal(git(remote, 'show', 'main:notes.md'), 'one');
    assert.ok(runtime.containers.has('harness-repo-a'));
    assert.deepEqual(admitted(clients), ['harness-repo-a']);
    commit('a', 'fixed\n');
    assert.equal(h.ship('a', { branch: '274-fix' }), true);
    assert.equal(git(remote, 'show', '274-fix:notes.md'), 'fixed');
  });

  it('refuses a bad branch name before it touches the worker', () => {
    const { h, remote, commit, runtime } = machine();
    h.start({ repo: 'repo' }, { from: remote, name: 'a' });
    commit('a', 'two\n');
    assert.throws(() => h.ship('a', { branch: 'bad..name' }), /not a branch name/);
    assert.ok(runtime.containers.has('harness-repo-a'));
  });
});

describe('workers', () => {
  it('reports each change with its tools and lists the omp sessions in its worker', () => {
    const { h, remote, runtime } = machine();
    h.start({ repo: 'repo' }, { from: remote, name: 'a' });
    const sessions = join(runtime.containers.get('harness-repo-a') ?? '', 'home/.omp/agent/sessions/--work--');
    mkdirSync(sessions, { recursive: true });
    writeFileSync(join(sessions, '2026_abc.jsonl'), '{}\n');
    const [worker] = h.workers();
    assert.equal(worker?.id, 'repo/a');
    assert.equal(worker?.tools.omp, '19.5.0');
    assert.deepEqual(h.sessions('a'), ['sessions/--work--/2026_abc.jsonl']);
  });

  it('reports a worker that lost a process for lack of memory', () => {
    const { h, remote, runtime } = machine();
    h.start({ repo: 'repo' }, { from: remote, name: 'a' });
    assert.equal(h.workers()[0]?.oomKilled, false);
    runtime.killed.add('harness-repo-a');
    assert.equal(h.workers()[0]?.oomKilled, true);
    assert.match(h.list()[0] ?? '', /killed for lack of memory; give the container runtime more memory/);
  });
});

describe('git identity', () => {
  const identityOf = (work: string) =>
    ['user.name', 'user.email'].map((key) => text(run('git', ['-C', work, 'config', '--local', '--get', key])));

  it('start makes the worker commit as the host git identity', () => {
    const { h, remote, work, said } = machine();
    h.start({ repo: 'repo' }, { from: remote, name: 'a' });
    assert.deepEqual(identityOf(work('a')), ['Dan', 'dan@example.com']);
    assert.ok(said.includes('… the worker commits as Dan <dan@example.com>'));
  });

  it('refresh brings a changed host identity into the worker', () => {
    const { h, remote, work, author } = machine();
    h.start({ repo: 'repo' }, { from: remote, name: 'a' });
    author.current = { name: 'Dana', email: 'dana@example.com' };
    h.refresh('a');
    assert.deepEqual(identityOf(work('a')), ['Dana', 'dana@example.com']);
  });

  it('start refuses, before starting a worker, when the host has no identity', () => {
    const { h, remote, runtime, author } = machine();
    author.current = undefined;
    assert.throws(() => h.start({ repo: 'repo' }, { from: remote, name: 'a' }), /missing user\.name or user\.email/);
    assert.equal(runtime.containers.size, 0);
  });

  it('refresh refuses when the host has no identity', () => {
    const { h, remote, author } = machine();
    h.start({ repo: 'repo' }, { from: remote, name: 'a' });
    author.current = undefined;
    assert.throws(() => h.refresh('a'), /missing user\.name or user\.email/);
  });
});

describe('a stopped worker', () => {
  const stopped = () => {
    const found = machine();
    found.h.start({ repo: 'repo' }, { from: found.remote, name: 'a' });
    found.runtime.stopped.add('harness-repo-a');
    return found;
  };

  it('shows as stopped, pointing to attach', () => {
    assert.match(stopped().h.list()[0] ?? '', /^repo\/a\tstopped \(harness attach starts it\)\t/);
  });

  it('attach reports a kill for lack of memory before starting it', () => {
    const { h, runtime, said } = stopped();
    runtime.killed.add('harness-repo-a');
    h.attach('a');
    assert.ok(said.includes('repo/a: a process was killed for lack of memory; give the container runtime more memory'));
  });

  it('attach starts it, then omp on the same session, then attaches', () => {
    const { h, runtime } = stopped();
    const [session] = runtime.sessions;
    h.attach('a');
    assert.equal(runtime.state('harness-repo-a'), 'running');
    assert.deepEqual(runtime.sessions.at(-1), session);
    assert.deepEqual(runtime.attached, ['harness-repo-a']);
  });

  it('is started by refresh', () => {
    const { h, runtime } = stopped();
    h.refresh('a');
    assert.equal(runtime.state('harness-repo-a'), 'running');
  });
});

describe('attach', () => {
  it('leaves omp alone on a worker that is running', () => {
    const { h, remote, runtime } = machine();
    h.start({ repo: 'repo' }, { from: remote, name: 'a' });
    const started = runtime.sessions.length;
    h.attach('a');
    assert.equal(runtime.sessions.length, started);
    assert.deepEqual(runtime.attached, ['harness-repo-a']);
  });

  it('names discard when the worker container is gone', () => {
    const { h, remote, runtime } = machine();
    h.start({ repo: 'repo' }, { from: remote, name: 'a' });
    runtime.containers.delete('harness-repo-a');
    assert.throws(() => h.attach('a'), /the worker container of repo\/a is gone; harness discard repo\/a/);
  });
});

describe('refresh onto a new image', () => {
  it('flags a worker on an old image, and refresh moves it with its checkout and omp state', () => {
    const { h, remote, runtime, commit, work, home, environment } = machine();
    h.start({ repo: 'repo' }, { from: remote, name: 'a' });
    commit('a', 'two\n');
    const container = runtime.containers.get('harness-repo-a') ?? '';
    writeFileSync(join(container, 'home/.omp/agent/note'), 'kept');
    environment.layer = 'layer2';
    runtime.image = 'sha256:newer';
    assert.match(h.list()[0] ?? '', /old image/);
    h.refresh('a');
    assert.equal(readFileSync(join(work('a'), 'notes.md'), 'utf8'), 'two\n');
    assert.equal(readFileSync(join(container, 'home/.omp/agent/note'), 'utf8'), 'kept');
    assert.match(readFileSync(join(container, 'home/.omp/agent/models.yml'), 'utf8'), /apiKey/);
    assert.equal(JSON.parse(readFileSync(join(home, 'runs/repo/a/run.json'), 'utf8')).image, 'sha256:newer-harness-worker-repo:env');
    assert.doesNotMatch(h.list()[0] ?? '', /old image/);
  });
});

describe('the repo environment', () => {
  it('builds the worker from the environment at the base commit and runs its postCreateCommand in /work', () => {
    const { h, remote, runtime, environment } = machine();
    environment.postCreate = ['pwd > created', ['touch', 'listed']];
    h.start({ repo: 'repo' }, { from: remote, name: 'a' });
    assert.deepEqual(environment.built, ['one\n']);
    assert.equal(runtime.images.get('harness-repo-a'), 'harness-worker-repo:env');
    const work = join(runtime.containers.get('harness-repo-a') ?? '', 'work');
    assert.ok(existsSync(join(work, 'created')));
    assert.ok(existsSync(join(work, 'listed')));
  });

  it('opens each forwarded port on the Mac, the next free one when another worker holds it', () => {
    const { h, remote, runtime, environment, said } = machine();
    environment.forwardPorts = [4173];
    h.start({ repo: 'repo' }, { from: remote, name: 'a' });
    h.start({ repo: 'repo' }, { name: 'b' });
    assert.ok(said.includes('port 4173 opens at http://127.0.0.1:4173'));
    assert.ok(said.includes('port 4173 opens at http://127.0.0.1:4174'));
    assert.ok(runtime.ran.some((argv) => argv.join(' ') === 'harness-ports 4173:14173'));
    assert.deepEqual(h.list().map((line) => line.split('\t').at(-1)), ['http://127.0.0.1:4173', 'http://127.0.0.1:4174']);
  });

  it('keeps a worker on its port when it refreshes', () => {
    const { h, remote, runtime, environment } = machine();
    environment.forwardPorts = [4173];
    h.start({ repo: 'repo' }, { from: remote, name: 'a' });
    h.start({ repo: 'repo' }, { name: 'b' });
    h.refresh('b');
    assert.deepEqual(runtime.relays.get('repo/b'), [{ port: 4173, host: 4174 }]);
  });

  it('closes the ports of a change it retires or discards', () => {
    const { h, remote, runtime, environment, commit } = machine();
    environment.forwardPorts = [4173];
    h.start({ repo: 'repo' }, { from: remote, name: 'a' });
    h.start({ repo: 'repo' }, { name: 'b' });
    commit('a', 'two\n');
    h.finish('repo/a', { yes: true });
    h.discard('repo/b', { yes: true });
    assert.equal(runtime.relays.size, 0);
  });

  it('listens again in a stopped worker that attach starts', () => {
    const { h, remote, runtime, environment } = machine();
    environment.forwardPorts = [4173];
    h.start({ repo: 'repo' }, { from: remote, name: 'a' });
    runtime.ran.length = 0;
    runtime.stopped.add('harness-repo-a');
    h.attach('a');
    assert.ok(runtime.ran.some((argv) => argv.join(' ') === 'harness-ports 4173:14173'));
  });

  it('verifies a change in the environment it describes, after its postCreateCommand', () => {
    const { h, remote, runtime, environment, commit } = machine();
    h.start({ repo: 'repo' }, { from: remote, name: 'a' });
    commit('a', 'two\n');
    h.finish('repo/a', { yes: true });
    environment.postCreate = ['touch created'];
    assert.equal(h.verify('repo/a'), true);
    assert.deepEqual(environment.built, ['one\n', 'two\n']);
    assert.ok(runtime.ran.some((argv) => argv[0] === 'harness-verify-repo-a' && argv.at(-1) === 'touch created'));
  });

  it('reports a refused environment without saying it was building it', () => {
    const { h, remote, environment, said } = machine();
    environment.refusal = 'repo\'s devcontainer.json sets what the harness doesn\'t apply';
    assert.throws(() => h.start({ repo: 'repo' }, { from: remote, name: 'a' }), /doesn't apply/);
    assert.ok(!said.some((line) => line.includes('building the environment')));
  });

  it('fails a verification whose postCreateCommand fails, without running the check', () => {
    const { h, remote, environment, commit } = machine();
    h.start({ repo: 'repo' }, { from: remote, name: 'a' });
    commit('a', 'two\n');
    h.finish('repo/a', { yes: true });
    environment.postCreate = ['false'];
    assert.equal(h.verify('repo/a'), false);
  });

  it('points a refused verification at the change rebased onto main', () => {
    const { h, remote, environment, commit, home } = machine();
    h.start({ repo: 'repo' }, { from: remote, name: 'a' });
    commit('a', 'two\n');
    h.finish('repo/a', { yes: true });
    environment.refusal = 'refused';
    assert.throws(() => h.verify('repo/a'),
      new RegExp(`^Error: refused\\nthe change rebased onto main is in ${join(home, 'runs/repo/a')}/candidate-[0-9a-f]{40}\\.bundle$`));
  });

  it('points a failed verification at the change rebased onto main', () => {
    const { h, remote, environment, commit, home, said } = machine();
    h.start({ repo: 'repo' }, { from: remote, name: 'a' });
    commit('a', 'two\n');
    h.finish('repo/a', { yes: true });
    environment.postCreate = ['false'];
    h.verify('repo/a');
    assert.match(said.at(-1) ?? '', new RegExp(`^the change rebased onto main is in ${join(home, 'runs/repo/a')}/candidate-[0-9a-f]{40}\\.bundle$`));
  });
});
