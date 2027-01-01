import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { workerTokensFile } from '../../adapters/files/worker-tokens.ts';
import { hostGit } from '../../adapters/git/git.ts';
import { runFiles } from '../../adapters/files/runs.ts';
import { reachFiles } from '../../adapters/files/reach.ts';
import { scratchFolders } from '../../adapters/files/scratch.ts';
import { harness, type Identity } from './harness.ts';
import type { Command } from '../../ports/environment.ts';
import type { Forward } from '../../domain/run.ts';
import type { Runtime } from '../../ports/runtime.ts';
import { commands } from '../../adapters/processes/shell.ts';

const { run, read } = commands;

const identity = {
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.com',
};
Object.assign(process.env, identity);

const git = (cwd: string, ...args: string[]) => read('git', args, { cwd });

const origin = (root: string, objectFormat: 'sha1' | 'sha256'): string => {
  const work = join(root, 'origin-work');
  mkdirSync(work);
  git(work, 'init', '--quiet', '--initial-branch', 'main', '--object-format', objectFormat);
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
      if (containers.has(container)) throw new Error(`Conflict. The container name "/${container}" is already in use`);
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
    output: (container, argv) => inside(container, argv).toString('utf8').trim(),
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
    version: () => undefined,
    uid: () => '1000',
  };
};

const machine = (answers: boolean[] = [], objectFormat: 'sha1' | 'sha256' = 'sha1') => {
  const settings = { current: 'theme:\n  dark: titanium\n' };
  const author: { current: Identity | undefined } = { current: { name: 'Dan', email: 'dan@example.com' } };
  const root = mkdtempSync(join(tmpdir(), 'harness-test-'));
  const remote = origin(root, objectFormat);
  const runtime = localRuntime(root);
  const said: string[] = [];
  const home = join(root, 'home');
  const current = { omp: '19.5.0', bun: '1.4.5', snippets: 'fed4321cba', harness: '9876abc54' };
  const plugin = join(root, 'plugin');
  mkdirSync(plugin);
  writeFileSync(join(plugin, 'marketplace.json'), '{}');
  const environment = {
    forwardPorts: [] as number[], postCreate: ['true'] as Command[], built: [] as string[], layer: 'layer1',
    refusal: undefined as string | undefined,
  };
  const workerImage = { ref: 'worker', ensure: () => false };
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
    settings: () => settings.current,
    identity: () => author.current,
    runtime,
    git: hostGit(commands, home),
    tokens: workerTokensFile(join(home, 'gateway', 'clients.json')),
    runs: runFiles(home),
    reach: reachFiles(home),
    scratch: scratchFolders,
    models: ['anthropic/*', 'openrouter/*', 'anthropic/claude-x'],
    workerImage,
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
    root, remote, runtime, said, home, h, work, commit, current, author, environment, workerImage, settings, clients: join(home, 'gateway', 'clients.json'),
  };
};

describe('start', () => {
  it('gives each change its own checkout at the base commit, and its own token', () => {
    const { h, remote, work, clients } = machine();
    h.start({ repo: 'repo' }, { from: remote, name: 'a' });
    h.start({ repo: 'repo' }, { name: 'b' });
    assert.equal(git(work('a'), 'branch', '--show-current'), 'a');
    assert.equal(git(work('b'), 'branch', '--show-current'), 'b');
    assert.equal(git(work('a'), 'rev-parse', 'HEAD'), git(work('b'), 'rev-parse', 'HEAD'));
    assert.equal(git(work('a'), 'remote', 'get-url', 'origin'), '/mirror');
    assert.deepEqual(workerTokensFile(clients).admitted(), ['harness-repo-a', 'harness-repo-b']);
  });

  it("mounts only the repo's own mirror, read-only, at /mirror", () => {
    const { h, remote, runtime, home } = machine();
    h.start({ repo: 'repo' }, { from: remote, name: 'a' });
    assert.ok(runtime.mounts.get('harness-repo-a')?.includes(`${join(home, 'mirrors', 'repo.git')}:/mirror:ro`));
  });

  it('mounts its run\'s out folder writable and its in folder read-only', () => {
    const { h, remote, runtime, home } = machine();
    h.start({ repo: 'repo' }, { from: remote, name: 'a' });
    const mounts = runtime.mounts.get('harness-repo-a') ?? [];
    assert.ok(mounts.includes(`${join(home, 'runs/repo/a/out')}:/harness/out`));
    assert.ok(mounts.includes(`${join(home, 'runs/repo/a/in')}:/harness/in:ro`));
  });

  it('mounts a writable shared folder that stays on the host after the worker ends', () => {
    const { h, remote, runtime, home } = machine();
    h.start({ repo: 'repo' }, { from: remote, name: 'a' });
    const shared = join(home, 'shared/repo/a');
    assert.ok(runtime.mounts.get('harness-repo-a')?.includes(`${shared}:/harness/shared`));
    writeFileSync(join(shared, 'note.md'), 'kept\n');
    h.discard('a', { yes: true });
    assert.equal(readFileSync(join(shared, 'note.md'), 'utf8'), 'kept\n');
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
    assert.deepEqual(record.tools, { omp: '19.5.0', bun: '1.4.5', snippets: 'fed4321cba', harness: '9876abc54' });
  });

  it('puts the snippets and harness plugins into the worker', () => {
    const { h, remote, runtime } = machine();
    h.start({ repo: 'repo' }, { from: remote, name: 'a' });
    const home = join(runtime.containers.get('harness-repo-a') ?? '', 'home');
    assert.ok(existsSync(join(home, 'snippets/marketplace.json')));
    assert.ok(existsSync(join(home, 'harness/marketplace.json')));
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
      '… resolving omp, Bun and snippets versions',
      '… building the environment of repo at <base>',
      '… starting worker harness-repo-a at <base>',
      '… the worker commits as Dan <dan@example.com>',
      '… postCreateCommand: true',
      '… omp 19.5.0 and bun 1.4.5 (installed once per version pair)',
      '… snippets and harness plugins, then omp in tmux',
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
});

describe('allow and disallow', () => {
  it('lets one worker reach a host, which the proxy reads from a folder named after its container', () => {
    const { h, remote, home } = machine();
    h.start({ repo: 'repo' }, { from: remote, name: 'a' });
    h.start({ repo: 'repo' }, { from: remote, name: 'b' });
    mkdirSync(join(home, 'reach/log'), { recursive: true });
    writeFileSync(join(home, 'reach/log/harness-repo-a.refused.jsonl'),
      ['api.example.com', 'other.com'].map((host, n) => JSON.stringify({ at: Date.now() + n, host })).join('\n'));
    assert.deepEqual(h.workers().map(({ hosts, refused }) => [hosts, refused]), [[[], ['other.com', 'api.example.com']], [[], []]]);
    h.allow('a', 'https://api.example.com/v1');
    h.allow('a', 'api.example.com');
    assert.equal(existsSync(join(home, 'reach/hosts/harness-repo-a/api.example.com')), true);
    assert.deepEqual(h.workers().map(({ hosts, refused }) => [hosts, refused]), [[['api.example.com'], ['other.com']], [[], []]]);
    h.disallow('a', 'api.example.com');
    assert.equal(existsSync(join(home, 'reach/hosts/harness-repo-a/api.example.com')), false);
    assert.throws(() => h.disallow('a', 'api.example.com'), /was not allowed api\.example\.com/);
  });

  it('refuses an unknown change and anything but a host name', () => {
    const { h, remote } = machine();
    h.start({ repo: 'repo' }, { from: remote, name: 'a' });
    assert.throws(() => h.allow('b', 'api.example.com'), /no change called b/);
    assert.throws(() => h.allow('a', '*.example.com'), /is not a host name/);
  });

  it('refuses a worker whose name the proxy could not recognise', () => {
    const { h, remote } = machine();
    h.start({ repo: 'repo' }, { from: remote, name: 'a-' });
    assert.throws(() => h.allow('a-', 'api.example.com'), /can't recognise a- by name/);
  });

  it('forgets what a worker was allowed and refused, whether it is discarded or done', () => {
    const { h, remote, home } = machine();
    for (const end of [h.discard, h.retire]) {
      h.start({ repo: 'repo' }, { from: remote, name: 'a' });
      h.allow('a', 'api.example.com');
      const refused = ['', '.1'].map((full) => join(home, `reach/log/harness-repo-a.refused.jsonl${full}`));
      const opened = join(home, 'reach/log/harness-repo-a.opened.jsonl');
      for (const file of [...refused, opened]) writeFileSync(file, '{}\n');
      end('repo/a');
      assert.deepEqual([join(home, 'reach/hosts/harness-repo-a'), ...refused, opened].map((path) => existsSync(path)), [false, false, false, true]);
    }
  });
});

describe('discard', () => {
  it('revokes the token and removes the worker and its record', () => {
    const { h, remote, home, runtime, clients } = machine();
    h.start({ repo: 'repo' }, { from: remote, name: 'a' });
    h.discard('a');
    assert.deepEqual(workerTokensFile(clients).admitted(), []);
    assert.equal(runtime.containers.size, 0);
    assert.equal(existsSync(join(home, 'runs/repo/a')), false);
    assert.deepEqual(h.list(), []);
  });

  it('asks first when the worker has unshipped commits, and keeps the worker on no', () => {
    const { h, remote, commit, runtime, clients } = machine([false]);
    h.start({ repo: 'repo' }, { from: remote, name: 'a' });
    commit('a', 'two\n');
    h.discard('a');
    assert.deepEqual(workerTokensFile(clients).admitted(), ['harness-repo-a']);
    assert.equal(runtime.containers.size, 1);
  });

  it('asks first when the worker has uncommitted changes', () => {
    const { h, remote, work, runtime } = machine([false]);
    h.start({ repo: 'repo' }, { from: remote, name: 'a' });
    writeFileSync(join(work('a'), 'notes.md'), 'unsaved\n');
    h.discard('a');
    assert.equal(runtime.containers.size, 1);
  });

  it('drops a worker without asking once a ship has pushed its commits', () => {
    const { h, remote, home, commit } = machine();
    h.start({ repo: 'repo' }, { from: remote, name: 'a' });
    commit('a', 'two\n');
    h.ship('a', { branch: '274-fix' });
    h.discard('a');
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

const ships = (home: string, change = 'a') =>
  readFileSync(join(home, 'runs/repo', change, 'log.jsonl'), 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));

const record = (home: string, change = 'a') => JSON.parse(readFileSync(join(home, 'runs/repo', change, 'run.json'), 'utf8'));

const hook = (remote: string, script: string) => {
  writeFileSync(join(remote, 'hooks', 'pre-receive'), `#!/bin/sh\n${script}\n`);
  chmodSync(join(remote, 'hooks', 'pre-receive'), 0o755);
};

describe('ship', () => {
  it('pushes the worker\'s commits to main and keeps the worker running, with its token', () => {
    const { h, remote, commit, runtime, clients, home } = machine();
    h.start({ repo: 'repo' }, { from: remote, name: 'a' });
    commit('a', 'two\n');
    assert.equal(h.ship('a'), true);
    assert.equal(git(remote, 'show', 'main:notes.md'), 'two');
    assert.ok(runtime.containers.has('harness-repo-a'));
    assert.deepEqual(workerTokensFile(clients).admitted(), ['harness-repo-a']);
    const [entry] = ships(home);
    assert.equal(entry.result, 'shipped');
    assert.equal(entry.target, 'main');
    assert.equal(entry.commit, git(remote, 'rev-parse', 'main'));
    assert.match(h.list()[0] ?? '', new RegExp(`^repo/a\\trunning\\t1 ship, last ${entry.commit.slice(0, 7)} to main at `));
  });

  it('carries only the new commits on the next ship, while the worker\'s origin/main predates the first ship', () => {
    const { h, remote, commit } = machine();
    h.start({ repo: 'repo' }, { from: remote, name: 'a' });
    commit('a', 'two\n');
    h.ship('a');
    commit('a', 'three\n');
    assert.equal(h.ship('a'), true);
    assert.equal(git(remote, 'show', 'main:notes.md'), 'three');
    assert.deepEqual(git(remote, 'log', '--format=%s', 'main').split('\n'), ['edit for a', 'edit for a', 'first']);
  });

  it('succeeds with nothing to push when main already has the worker\'s commits', () => {
    const { h, remote, commit, said } = machine();
    h.start({ repo: 'repo' }, { from: remote, name: 'a' });
    commit('a', 'two\n');
    h.ship('a');
    assert.equal(h.ship('a'), true);
    assert.match(said.at(-1) ?? '', /^repo\/a's commits are already on main [0-9a-f]{7}; nothing to push$/);
  });

  it('refuses uncommitted changes, and a worker with no commits', () => {
    const { h, remote, work } = machine();
    h.start({ repo: 'repo' }, { from: remote, name: 'a' });
    assert.throws(() => h.ship('a'), /commits are all on main already/);
    writeFileSync(join(work('a'), 'notes.md'), 'unsaved\n');
    assert.throws(() => h.ship('a'), /uncommitted changes/);
  });

  it('keeps a failed check off main and the worker running, and marks it stuck on a second failure in a row', () => {
    const { h, remote, commit, runtime, home, said } = machine();
    h.start({ repo: 'repo' }, { from: remote, name: 'a' });
    commit('a', 'broken\n');
    assert.equal(h.ship('a'), false);
    assert.equal(git(remote, 'show', 'main:notes.md'), 'one');
    assert.ok(runtime.containers.has('harness-repo-a'));
    assert.match(said.at(-1) ?? '', /^repo\/a not shipped: the check failed on [0-9a-f]{7}, main [0-9a-f]{7}$/);
    assert.equal(record(home).state, 'running');
    assert.equal(h.ship('a'), false);
    assert.equal(record(home).state, 'stuck');
    assert.match(h.list()[0] ?? '', /^repo\/a\tstuck: the check failed on /);
    commit('a', 'fixed\n');
    assert.equal(h.ship('a'), true);
    assert.equal(record(home).state, 'running');
    assert.equal(record(home).stuck, undefined);
  });

  it('marks a worker stuck at once when its commits conflict with main, naming the files', () => {
    const { h, remote, commit, home } = machine();
    h.start({ repo: 'repo' }, { from: remote, name: 'a' });
    h.start({ repo: 'repo' }, { name: 'b' });
    commit('a', 'from a\n');
    commit('b', 'from b\n');
    h.ship('a');
    assert.equal(h.ship('b'), false);
    assert.equal(record(home, 'b').state, 'stuck');
    assert.match(record(home, 'b').stuck, /^rebase onto main [0-9a-f]{7} conflicts in notes\.md$/);
    assert.deepEqual(ships(home, 'b')[0].files, ['notes.md']);
  });

  it('rebases and checks once more when main refuses the push', () => {
    const { h, remote, commit, home, root } = machine();
    h.start({ repo: 'repo' }, { from: remote, name: 'a' });
    commit('a', 'two\n');
    hook(remote, `[ -e ${root}/refused ] && exit 0; touch ${root}/refused; exit 1`);
    assert.equal(h.ship('a'), true);
    assert.equal(git(remote, 'show', 'main:notes.md'), 'two');
    assert.deepEqual(ships(home).map((entry) => entry.result), ['refused', 'shipped']);
  });

  it('marks a worker stuck when main refuses the push twice, offering a branch', () => {
    const { h, remote, commit, home } = machine();
    h.start({ repo: 'repo' }, { from: remote, name: 'a' });
    commit('a', 'two\n');
    hook(remote, 'grep -q refs/heads/main && exit 1\nexit 0');
    assert.equal(h.ship('a'), false);
    assert.equal(git(remote, 'show', 'main:notes.md'), 'one');
    assert.equal(record(home).state, 'stuck');
    assert.match(record(home).stuck, /refused.*--branch <name>/s);
  });

  it('pushes to the branch it is given, and again to that branch after more commits', () => {
    const { h, remote, commit } = machine();
    h.start({ repo: 'repo' }, { from: remote, name: 'a' });
    commit('a', 'two\n');
    assert.equal(h.ship('a', { branch: '274-fix' }), true);
    commit('a', 'three\n');
    assert.equal(h.ship('a', { branch: '274-fix' }), true);
    assert.equal(git(remote, 'show', '274-fix:notes.md'), 'three');
    assert.equal(git(remote, 'show', 'main:notes.md'), 'one');
  });

  it('refuses to push over a branch someone else moved', () => {
    const { h, remote, commit, root } = machine();
    h.start({ repo: 'repo' }, { from: remote, name: 'a' });
    commit('a', 'two\n');
    h.ship('a', { branch: '274-fix' });
    const other = join(root, 'other');
    git(root, 'clone', '--quiet', '--branch', '274-fix', remote, other);
    writeFileSync(join(other, 'extra.md'), 'theirs\n');
    git(other, 'add', '.');
    git(other, 'commit', '--quiet', '-m', 'theirs');
    git(other, 'push', '--quiet', 'origin', '274-fix');
    commit('a', 'three\n');
    assert.equal(h.ship('a', { branch: '274-fix' }), false);
    assert.equal(git(remote, 'show', '274-fix:extra.md'), 'theirs');
  });

  it('refuses a bad branch name before it touches the worker', () => {
    const { h, remote, commit, runtime } = machine();
    h.start({ repo: 'repo' }, { from: remote, name: 'a' });
    commit('a', 'two\n');
    assert.throws(() => h.ship('a', { branch: 'bad..name' }), /not a branch name/);
    assert.ok(runtime.containers.has('harness-repo-a'));
  });
});

const send = (work: string, dir: string, n: number, done = false, bundle = true) => {
  mkdirSync(join(dir, 'out'), { recursive: true });
  if (bundle) git(work, 'bundle', 'create', '--quiet', join(dir, 'out', `${n}.bundle`), 'HEAD', '^origin/main');
  writeFileSync(join(dir, 'out', `${n}.json`), JSON.stringify({ done }));
};

const answered = (home: string, n: number, change = 'a') =>
  JSON.parse(readFileSync(join(home, 'runs/repo', change, 'in', `${n}.json`), 'utf8'));

describe('a request from the worker', () => {
  for (const objectFormat of ['sha1', 'sha256'] as const) {
    it(`ships the bundle the worker of a ${objectFormat} repo sent and answers in in/`, () => {
      const { h, remote, commit, work, home, runtime } = machine([], objectFormat);
      h.start({ repo: 'repo' }, { from: remote, name: 'a' });
      commit('a', 'two\n');
      send(work('a'), join(home, 'runs/repo/a'), 1);
      assert.equal(h.ship('a', { request: 1 }), true);
      assert.equal(git(remote, 'show', 'main:notes.md'), 'two');
      const answer = answered(home, 1);
      assert.equal(answer.result, 'shipped');
      assert.equal(answer.commit, git(remote, 'rev-parse', 'main'));
      assert.ok(runtime.containers.has('harness-repo-a'));
    });
  }

  it('answers a failed check with its reason', () => {
    const { h, remote, commit, work, home } = machine();
    h.start({ repo: 'repo' }, { from: remote, name: 'a' });
    commit('a', 'broken\n');
    send(work('a'), join(home, 'runs/repo/a'), 1);
    assert.equal(h.ship('a', { request: 1 }), false);
    assert.equal(answered(home, 1).result, 'failed');
    assert.match(answered(home, 1).reason, /^the check failed on /);
  });

  it('refuses a request file that is a link, and answers why', () => {
    const { h, remote, commit, work, home, root } = machine();
    h.start({ repo: 'repo' }, { from: remote, name: 'a' });
    commit('a', 'two\n');
    const dir = join(home, 'runs/repo/a');
    send(work('a'), dir, 1);
    writeFileSync(join(root, 'elsewhere.json'), '{}');
    rmSync(join(dir, 'out', '1.json'));
    symlinkSync(join(root, 'elsewhere.json'), join(dir, 'out', '1.json'));
    assert.throws(() => h.ship('a', { request: 1 }), /1\.json must be a regular file/);
    assert.equal(answered(home, 1).result, 'failed');
    assert.equal(git(remote, 'show', 'main:notes.md'), 'one');
  });

  it('retires the worker after shipping a done request, keeping its agent files and ship log', () => {
    const { h, remote, commit, work, home, runtime, clients } = machine();
    h.start({ repo: 'repo' }, { from: remote, name: 'a' });
    const sessions = join(runtime.containers.get('harness-repo-a') ?? '', 'home/.omp/agent/sessions');
    mkdirSync(sessions, { recursive: true });
    writeFileSync(join(sessions, 'one.jsonl'), '{}\n');
    commit('a', 'two\n');
    send(work('a'), join(home, 'runs/repo/a'), 1, true);
    assert.equal(h.ship('a', { request: 1 }), true);
    assert.equal(git(remote, 'show', 'main:notes.md'), 'two');
    assert.equal(runtime.containers.size, 0);
    assert.deepEqual(workerTokensFile(clients).admitted(), []);
    assert.equal(existsSync(join(home, 'runs/repo/a')), false);
    const history = join(home, 'history/repo/a');
    assert.match(readFileSync(join(history, 'log.jsonl'), 'utf8'), /"result":"shipped"/);
    assert.match(read('tar', ['-t', '-f', join(history, 'agent.tar')]), /sessions\/one\.jsonl/);
  });

  it('ends a worker on a done request with nothing left to ship', () => {
    const { h, remote, home, runtime } = machine();
    h.start({ repo: 'repo' }, { from: remote, name: 'a' });
    send('', join(home, 'runs/repo/a'), 1, true, false);
    assert.equal(h.ship('a', { request: 1 }), true);
    assert.equal(runtime.containers.size, 0);
  });

  it('replaces a verify container an earlier attempt left behind', () => {
    const { h, remote, commit, work, home, runtime } = machine();
    h.start({ repo: 'repo' }, { from: remote, name: 'a' });
    commit('a', 'two\n');
    runtime.startRunner('harness-verify-repo-a', 'left-behind');
    send(work('a'), join(home, 'runs/repo/a'), 1);
    assert.equal(h.ship('a', { request: 1 }), true);
    assert.equal(answered(home, 1).result, 'shipped');
    assert.equal(runtime.containers.has('harness-verify-repo-a'), false);
  });

  it('answers an attempt that throws as a failure, and a second one leaves the worker stuck', () => {
    const { h, remote, commit, work, home, environment } = machine();
    h.start({ repo: 'repo' }, { from: remote, name: 'a' });
    commit('a', 'two\n');
    environment.refusal = 'devcontainer.json sets runArgs';
    send(work('a'), join(home, 'runs/repo/a'), 1);
    assert.equal(h.ship('a', { request: 1 }), false);
    assert.deepEqual(answered(home, 1), { result: 'failed', reason: 'devcontainer.json sets runArgs\nthe change rebased onto main is in '
      + `${join(home, 'runs/repo/a/candidate.bundle')}` });
    send(work('a'), join(home, 'runs/repo/a'), 2);
    assert.equal(h.ship('a', { request: 2 }), false);
    assert.equal(answered(home, 2).result, 'stuck');
  });

  it('leaves a request unanswered while another ship of the change runs', () => {
    const { h, remote, commit, work, home } = machine();
    h.start({ repo: 'repo' }, { from: remote, name: 'a' });
    commit('a', 'two\n');
    const dir = join(home, 'runs/repo/a');
    writeFileSync(join(dir, 'ship.lock'), `${process.pid}\n`);
    send(work('a'), dir, 1);
    assert.throws(() => h.ship('a', { request: 1 }), new RegExp(`repo/a is being shipped already, by pid ${process.pid}`));
    assert.equal(existsSync(join(dir, 'in', '1.json')), false);
  });

  it('takes over a ship lock whose process has ended', () => {
    const { h, remote, commit, work, home } = machine();
    h.start({ repo: 'repo' }, { from: remote, name: 'a' });
    commit('a', 'two\n');
    const dir = join(home, 'runs/repo/a');
    writeFileSync(join(dir, 'ship.lock'), '2147483646\n');
    send(work('a'), dir, 1);
    assert.equal(h.ship('a', { request: 1 }), true);
    assert.equal(existsSync(join(dir, 'ship.lock')), false);
  });

  it('keeps the worker when a done request fails its check', () => {
    const { h, remote, commit, work, home, runtime } = machine();
    h.start({ repo: 'repo' }, { from: remote, name: 'a' });
    commit('a', 'broken\n');
    send(work('a'), join(home, 'runs/repo/a'), 1, true);
    assert.equal(h.ship('a', { request: 1 }), false);
    assert.ok(runtime.containers.has('harness-repo-a'));
    assert.equal(answered(home, 1).result, 'failed');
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
    assert.deepEqual(h.peek('a'), { files: ['sessions/--work--/2026_abc.jsonl'], tail: undefined });
  });

  it('tails the session written last, leaving out subagents', () => {
    const { h, remote, runtime } = machine();
    h.start({ repo: 'repo' }, { from: remote, name: 'a' });
    assert.deepEqual(h.peek('a'), { files: [], tail: undefined });
    const sessions = join(runtime.containers.get('harness-repo-a') ?? '', 'home/.omp/agent/sessions/--work--');
    mkdirSync(join(sessions, '2026_new'), { recursive: true });
    const write = (file: string, title: string, text: string, written: number) => {
      const message = { type: 'message', timestamp: '2026-12-24T03:41:40Z', message: { role: 'assistant', content: [{ type: 'text', text }] } };
      writeFileSync(join(sessions, file), [{ type: 'title', title }, { type: 'custom', data: 'x' }, message].map((line) => JSON.stringify(line)).join('\n'));
      utimesSync(join(sessions, file), written, written);
    };
    write('2026_new.jsonl', 'Newer', 'on it', 2_000);
    write('2026_old.jsonl', 'Older', 'done', 1_000);
    write('2026_new/Helper.jsonl', 'Helper', 'helping', 3_000);
    write('2026_new/Later.jsonl', 'Later', 'helping', Date.now() / 1000 + 5);
    const { files, tail } = h.peek('a');
    assert.deepEqual(files, ['sessions/--work--/2026_new.jsonl', 'sessions/--work--/2026_old.jsonl']);
    assert.equal(tail?.title, 'Newer');
    assert.deepEqual(tail?.events, ['on it']);
    runtime.stopped.add('harness-repo-a');
    assert.deepEqual(h.peek('a'), { files: [] });
  });

  it('tails the subagents that wrote in the last half hour', () => {
    const { h, remote, runtime } = machine();
    h.start({ repo: 'repo' }, { from: remote, name: 'a' });
    const sessions = join(runtime.containers.get('harness-repo-a') ?? '', 'home/.omp/agent/sessions/--work--');
    mkdirSync(join(sessions, '2026_abc'), { recursive: true });
    const write = (file: string, title: string, content: Record<string, unknown>[], minutesAgo: number) => {
      const message = { type: 'message', timestamp: '2026-12-24T03:41:40Z', message: { role: 'assistant', content } };
      writeFileSync(join(sessions, file), [{ type: 'title', title }, message].map((line) => JSON.stringify(line)).join('\n'));
      const written = Date.now() / 1000 - minutesAgo * 60;
      utimesSync(join(sessions, file), written, written);
    };
    const call = (name: string) => [{ type: 'toolCall', name, arguments: {} }];
    write('2026_abc.jsonl', 'Main', call('wait'), 0);
    write('2026_abc/Recent.jsonl', 'Recent', call('bash'), 20);
    write('2026_abc/Stale.jsonl', 'Stale', call('bash'), 40);
    assert.deepEqual(h.peek('a').tail?.events, ['… Recent → bash']);
  });

  it('reports a worker that lost a process for lack of memory', () => {
    const { h, remote, runtime } = machine();
    h.start({ repo: 'repo' }, { from: remote, name: 'a' });
    assert.equal(h.workers()[0]?.oomKilled, false);
    runtime.killed.add('harness-repo-a');
    assert.equal(h.workers()[0]?.oomKilled, true);
    assert.match(h.list()[0] ?? '', /killed for lack of memory; the worker reached its memory limit or the container runtime ran out/);
  });
});

describe('git identity', () => {
  const identityOf = (work: string) =>
    ['user.name', 'user.email'].map((key) => read('git', ['-C', work, 'config', '--local', '--get', key]));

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
    assert.ok(said.includes('repo/a: a process was killed for lack of memory; the worker reached its memory limit or the container runtime ran out, so check for processes the worker left running'));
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

  it('starts omp again on a running worker whose session is gone', () => {
    const { h, remote, runtime } = machine();
    h.start({ repo: 'repo' }, { from: remote, name: 'a' });
    const [session] = runtime.sessions;
    omp.report = 'omp exited with status unknown';
    const stream = runtime.stream.bind(runtime);
    runtime.stream = (container, argv) => {
      stream(container, argv);
      omp.report = '';
    };
    try {
      h.attach('a');
    } finally {
      omp.report = '';
    }
    assert.deepEqual(runtime.sessions.at(-1), session);
    assert.deepEqual(runtime.attached, ['harness-repo-a']);
  });

  it('says the change is done when a done ship retires the worker during the attach', () => {
    const { h, remote, runtime, said, home } = machine();
    h.start({ repo: 'repo' }, { from: remote, name: 'a' });
    runtime.attach = () => {
      h.retire('a');
      throw new Error('docker exec -it harness-repo-a tmux attach -t omp exited with 137');
    };
    h.attach('a');
    assert.equal(said.at(-1), `repo/a is done; its worker is retired and its history is in ${join(home, 'history/repo/a')}`);
  });

  it('rethrows an attach failure while the worker is still there', () => {
    const { h, remote, runtime } = machine();
    h.start({ repo: 'repo' }, { from: remote, name: 'a' });
    runtime.attach = () => {
      throw new Error('docker exec -it harness-repo-a tmux attach -t omp exited with 1');
    };
    assert.throws(() => h.attach('a'), /exited with 1/);
  });

  it('names discard when the worker container is gone', () => {
    const { h, remote, runtime } = machine();
    h.start({ repo: 'repo' }, { from: remote, name: 'a' });
    runtime.containers.delete('harness-repo-a');
    assert.throws(() => h.attach('a'), /the worker container of repo\/a is gone; harness discard repo\/a/);
  });
});

describe('refresh onto a new image', () => {
  it('moves a worker whose container lacks the request mounts onto one that has them', () => {
    const { h, remote, runtime, home } = machine();
    h.start({ repo: 'repo' }, { from: remote, name: 'a' });
    rmSync(join(home, 'runs/repo/a/out'), { recursive: true });
    runtime.mounts.set('harness-repo-a', []);
    h.refresh('a');
    assert.ok(runtime.mounts.get('harness-repo-a')?.includes(`${join(home, 'runs/repo/a/out')}:/harness/out`));
    assert.ok(existsSync(join(home, 'runs/repo/a/out')));
  });

  it('moves a worker that has no shared folder onto a container that mounts one', () => {
    const { h, remote, runtime, home } = machine();
    h.start({ repo: 'repo' }, { from: remote, name: 'a' });
    rmSync(join(home, 'shared/repo/a'), { recursive: true });
    runtime.mounts.set('harness-repo-a', []);
    h.refresh('a');
    assert.ok(runtime.mounts.get('harness-repo-a')?.includes(`${join(home, 'shared/repo/a')}:/harness/shared`));
  });

  it('flags a worker started on settings you have since edited, until refresh gives it yours', () => {
    const { h, remote, settings } = machine();
    h.start({ repo: 'repo' }, { from: remote, name: 'a' });
    assert.equal(h.workers()[0]?.oldSettings, false);
    settings.current = 'theme:\n  dark: basalt\n';
    assert.equal(h.workers()[0]?.oldSettings, true);
    assert.match(h.list()[0] ?? '', /old settings: harness refresh applies yours/);
    h.refresh('a');
    assert.equal(h.workers()[0]?.oldSettings, false);
    assert.doesNotMatch(h.list()[0] ?? '', /old settings/);
  });

  it('does not call settings old when the record does not say which the worker got', () => {
    const { h, remote, settings, home } = machine();
    h.start({ repo: 'repo' }, { from: remote, name: 'a' });
    const file = join(home, 'runs/repo/a/run.json');
    const { settings: _, ...recorded } = JSON.parse(readFileSync(file, 'utf8'));
    writeFileSync(file, JSON.stringify(recorded));
    settings.current = 'theme:\n  dark: basalt\n';
    assert.equal(h.workers()[0]?.oldSettings, false);
  });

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

  it('builds a missing worker image before it touches the container, so a failed build leaves the worker as it was', () => {
    const { h, remote, runtime, said, workerImage } = machine();
    h.start({ repo: 'repo' }, { from: remote, name: 'a' });
    const inContainer = join(runtime.containers.get('harness-repo-a') ?? '', 'home/only-in-this-container');
    writeFileSync(inContainer, '');
    runtime.image = 'sha256:newer';
    workerImage.ensure = () => {
      throw new Error('the build failed');
    };
    assert.throws(() => h.refresh('a'), /the build failed/);
    assert.ok(existsSync(inContainer));
    assert.equal(runtime.sessions.length, 1);
    workerImage.ensure = () => true;
    h.refresh('a');
    assert.ok(said.includes('built worker'));
    assert.equal(runtime.sessions.length, 2);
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

  it('closes the ports of a change it discards', () => {
    const { h, remote, runtime, environment } = machine();
    environment.forwardPorts = [4173];
    h.start({ repo: 'repo' }, { from: remote, name: 'a' });
    h.discard('repo/a', { yes: true });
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

  it('checks a change in the environment it describes, after its postCreateCommand', () => {
    const { h, remote, runtime, environment, commit } = machine();
    h.start({ repo: 'repo' }, { from: remote, name: 'a' });
    commit('a', 'two\n');
    environment.postCreate = ['touch created'];
    assert.equal(h.ship('repo/a'), true);
    assert.deepEqual(environment.built, ['one\n', 'two\n']);
    assert.ok(runtime.ran.some((argv) => argv[0] === 'harness-verify-repo-a' && argv.at(-1) === 'touch created'));
  });

  it('reports a refused environment without saying it was building it', () => {
    const { h, remote, environment, said } = machine();
    environment.refusal = 'repo\'s devcontainer.json sets what the harness doesn\'t apply';
    assert.throws(() => h.start({ repo: 'repo' }, { from: remote, name: 'a' }), /doesn't apply/);
    assert.ok(!said.some((line) => line.includes('building the environment')));
  });

  it('fails a check whose postCreateCommand fails, without running the check', () => {
    const { h, remote, environment, commit } = machine();
    h.start({ repo: 'repo' }, { from: remote, name: 'a' });
    commit('a', 'two\n');
    environment.postCreate = ['false'];
    assert.equal(h.ship('repo/a'), false);
  });

  it('points a refused check at the change rebased onto main', () => {
    const { h, remote, environment, commit, home } = machine();
    h.start({ repo: 'repo' }, { from: remote, name: 'a' });
    commit('a', 'two\n');
    environment.refusal = 'refused';
    assert.throws(() => h.ship('repo/a'),
      new RegExp(`^Error: refused\\nthe change rebased onto main is in ${join(home, 'runs/repo/a')}/candidate\\.bundle$`));
  });

  it('points a failed check at the change rebased onto main', () => {
    const { h, remote, environment, commit, home, said } = machine();
    h.start({ repo: 'repo' }, { from: remote, name: 'a' });
    commit('a', 'two\n');
    environment.postCreate = ['false'];
    h.ship('repo/a');
    assert.ok(said.includes(`the change rebased onto main is in ${join(home, 'runs/repo/a')}/candidate.bundle`));
  });
});
