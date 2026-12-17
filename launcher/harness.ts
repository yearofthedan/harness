import { randomInt, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { admit, revoke } from './clients.ts';
import type { CheckedEnvironment, Command, Environment } from './environment.ts';
import { corepackCache, type Forward, gateway, pnpmCache, pnpmStore, portOffset, type Runtime, toolsVolume } from './runtime.ts';
import { type Run, text } from './shell.ts';

export type Tools = { omp: string; bun: string; ponytail: string; snippets: string };
export type Plugin = 'ponytail' | 'snippets';

export type Setup = {
  run: Run;
  tools: () => Tools;
  archive: (plugin: Plugin, ref: string) => Buffer;
  runtime: Runtime;
  home: string;
  models: string[];
  settings: () => string;
  identity: () => Identity | undefined;
  environment: {
    check(workspace: string, repo: string): CheckedEnvironment;
    build(workspace: string, repo: string, checked: CheckedEnvironment): Environment;
  };
  workerImage: string;
  layer: string;
  proxyImage: string;
  confirm: (question: string) => boolean;
  say: (line: string) => void;
};

export type Identity = { name: string; email: string };

export const missingIdentityFix = 'git on this machine is missing user.name or user.email, and a worker commits as you. '
  + 'Run: git config --global user.name "Your Name" && git config --global user.email you@example.com';

type RunRecord = {
  repo: string;
  change: string;
  base: string;
  image: string;
  layer?: string;
  ports?: Forward[];
  session: string;
  tools: Tools;
  toolHistory: Tools[];
  state: 'running' | 'finished' | 'published';
};

export type Worker = {
  id: string; state: string; age?: string; base: string; tools: Tools; toolHistory: Tools[]; oldImage: boolean;
  oomKilled: boolean; links: string[];
};

const link = ({ host }: Forward) => `http://127.0.0.1:${host}`;

export const stoppedNote = 'harness attach starts it';

export const oomKilledNote = 'a process was killed for lack of memory; give the container runtime more memory';

type Verification = { candidate: string; main: string; image: string; passed: boolean };

export const stepPrefix = '… ';

const name = /^[a-z0-9][a-z0-9._-]*$/;

export const parse = (id: string): { repo: string; change: string } => {
  const [repo = '', change = '', ...rest] = id.split('/');
  if (!name.test(repo) || !name.test(change) || rest.length > 0) {
    throw new Error(`${id} is not a change: write <repo>/<change>, lowercase letters, digits, dots and dashes`);
  }
  return { repo, change };
};

const adjectives = ['amber', 'brave', 'calm', 'clever', 'eager', 'fuzzy', 'gentle', 'happy', 'hopeful', 'jolly',
  'keen', 'lively', 'lucky', 'mellow', 'nimble', 'plucky', 'quiet', 'rapid', 'sunny', 'swift', 'tidy', 'witty'];
const nouns = ['badger', 'comet', 'falcon', 'fern', 'gecko', 'heron', 'koala', 'lynx', 'maple', 'otter', 'panda',
  'pebble', 'puffin', 'quokka', 'raven', 'robin', 'tiger', 'unicorn', 'walrus', 'willow', 'wombat', 'yak'];
const pick = (words: string[]) => words[randomInt(words.length)];

export type RepoSource = { repo: string; from?: string };

export const repoSource = (spec: string | undefined, originUrl: () => string): RepoSource => {
  if (spec) {
    const [owner, project, ...rest] = spec.split('/');
    if (project === undefined) return { repo: spec };
    if (rest.length > 0 || !owner || !project) throw new Error(`${spec} is not a repo: write <repo> or <owner>/<repo>`);
    return { repo: project.toLowerCase(), from: `https://github.com/${owner}/${project}.git` };
  }
  let url: string;
  try {
    url = originUrl();
  } catch {
    throw new Error('harness start needs a repo: run it inside a checkout with an origin remote, or name one: harness start <repo>');
  }
  return { repo: basename(url.replace(/\/+$/, ''), '.git').toLowerCase(), from: url };
};

const workerAgentFiles =
  'cd "$HOME/.omp/agent" 2>/dev/null || exit 0; set -- $(ls -d lessons sessions implement 2>/dev/null); [ $# -eq 0 ] || tar -c "$@"';

export const harness = (setup: Setup) => {
  const { run, runtime, home, say } = setup;
  const step = (text: string) => say(`${stepPrefix}${text}`);
  const git = (args: string[], quiet = false) => text(run('git', args, { quiet }));
  const mirror = (repo: string) => join(home, 'mirrors', `${repo}.git`);
  const clients = join(home, 'gateway', 'clients.json');
  const runDir = (repo: string, change: string) => join(home, 'runs', repo, change);
  const worker = (repo: string, change: string) => `harness-${repo}-${change}`;

  const changes = (): { repo: string; change: string }[] => {
    const root = join(home, 'runs');
    if (!existsSync(root)) return [];
    return run('find', [root, '-mindepth', '3', '-maxdepth', '3', '-name', 'run.json']).toString('utf8').split('\n')
      .filter(Boolean).map((file) => {
        const [change = '', repo = ''] = file.split('/').slice(-3, -1).reverse();
        return { repo, change };
      });
  };

  const resolve = (id: string) => {
    if (id === '') throw new Error('name a change: harness list shows them');
    if (id.includes('/')) return parse(id);
    const found = changes().filter(({ change }) => change === id);
    if (found.length === 1 && found[0]) return found[0];
    if (found.length > 1) throw new Error(`${id} names a change in ${found.map(({ repo }) => repo).join(' and ')}: write <repo>/${id}`);
    throw new Error(`no change called ${id}; harness list shows them`);
  };

  const fresh = (): string => {
    const taken = new Set(changes().map(({ change }) => change));
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const candidate = `${pick(adjectives)}-${pick(nouns)}`;
      if (!taken.has(candidate)) return candidate;
    }
    throw new Error('could not find a free change name; pass --name');
  };

  const load = (id: string) => {
    const { repo, change } = resolve(id);
    const file = join(runDir(repo, change), 'run.json');
    if (!existsSync(file)) throw new Error(`no change called ${id}; harness list shows them`);
    const record: RunRecord = JSON.parse(readFileSync(file, 'utf8'));
    const save = (next: RunRecord) => writeFileSync(file, `${JSON.stringify(next, null, 2)}\n`);
    return { record, save, dir: runDir(repo, change), container: worker(repo, change), mirror: mirror(repo) };
  };

  const fetchMirror = (repo: string, from?: string): string => {
    const path = mirror(repo);
    if (existsSync(path)) git(['-C', path, 'fetch', '--quiet', '--prune', 'origin']);
    else if (from) git(['clone', '--quiet', '--mirror', from, path]);
    else throw new Error(`there is no mirror of ${repo} yet: pass --from <git url> on its first start`);
    return path;
  };

  const scratch = (prefix: string) => mkdtempSync(join(tmpdir(), `harness-${prefix}-`));

  const environmentAt = (repository: string, rev: string, repo: string): Environment => {
    const workspace = scratch('environment');
    try {
      run('tar', ['-x', '-C', workspace], { input: run('git', ['-C', repository, 'archive', '--format=tar', rev]), quiet: true });
      const checked = setup.environment.check(workspace, repo);
      step(`building the environment of ${repo} at ${rev.slice(0, 7)}`);
      return setup.environment.build(workspace, repo, checked);
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }
  };

  const argv = (command: Command) => typeof command === 'string' ? ['sh', '-c', command] : command;
  const shown = (command: Command) => typeof command === 'string' ? command : command.join(' ');

  const postCreate = (container: string, environment: Environment) => {
    for (const command of environment.postCreate) {
      step(`postCreateCommand: ${shown(command)}`);
      runtime.stream(container, argv(command));
    }
  };

  const listen = (container: string, ports: Forward[]) => {
    if (ports.length > 0) runtime.exec(container, ['harness-ports', ...ports.map(({ port }) => `${port}:${port + portOffset}`)]);
  };

  const forward = (id: string, container: string, wanted: number[], before: Forward[] = []): Forward[] => {
    const ports = wanted.map((port) => before.find((known) => known.port === port) ?? { port, host: port });
    listen(container, ports);
    const published = runtime.startRelays(id, container, ports, setup.proxyImage);
    for (const forwarded of published) say(`port ${forwarded.port} opens at ${link(forwarded)}`);
    return published;
  };

  const workerModels = (token: string) => {
    const providers = [...new Set(setup.models.map((grant) => grant.split('/')[0]))];
    return `providers:\n${providers.map((provider) =>
      `  ${provider}:\n    transport: pi-native\n    baseUrl: http://${gateway}:4000\n    apiKey: ${token}\n`).join('')}`;
  };

  const toolsDir = (tools: Tools) => `omp-${tools.omp}-bun-${tools.bun}`;

  const deliver = (container: string, tools: Tools, session: string) => {
    step(`omp ${tools.omp} and bun ${tools.bun} (installed once per version pair)`);
    runtime.installTools(setup.workerImage, ['harness-tools', tools.bun, tools.omp]);
    const unpack = (plugin: Plugin, ref: string) =>
      runtime.exec(container, ['sh', '-c', `rm -rf "$HOME/${plugin}" && mkdir -p "$HOME/${plugin}" && tar -x -C "$HOME/${plugin}"`],
        setup.archive(plugin, ref));
    unpack('ponytail', tools.ponytail);
    unpack('snippets', tools.snippets);
    runtime.exec(container, ['sh', '-c', 'mkdir -p "$HOME/.omp/agent" && cat > "$HOME/.omp/agent/config.yml"'],
      setup.settings());
    step('Ponytail and snippets plugins, then omp in tmux');
    runtime.stream(container, ['harness-session', session, toolsDir(tools)]);
  };

  const requireIdentity = (): Identity => {
    const found = setup.identity();
    if (!found) throw new Error(missingIdentityFix);
    return found;
  };

  const commitAs = (container: string, { name, email }: Identity) => {
    step(`the worker commits as ${name} <${email}>`);
    runtime.exec(container, ['git', '-C', '/work', 'config', 'user.name', name]);
    runtime.exec(container, ['git', '-C', '/work', 'config', 'user.email', email]);
  };

  const ompRunning = (id: string, container: string) => {
    step('checking omp stays up');
    const report = text(runtime.exec(container, ['harness-omp-alive']));
    if (report !== '') {
      throw new Error(`omp exited in ${id} right after it started:\n${report}\n`
        + `harness attach ${id} shows its pane; omp's own log is under ~/.omp/logs in the worker; `
        + `harness refresh ${id} starts it again`);
    }
  };

  const startIfStopped = (id: string, container: string): boolean => {
    const state = runtime.state(container);
    if (state === undefined) throw new Error(`the worker container of ${id} is gone; harness discard ${id} drops the change`);
    if (state === 'running') return false;
    if (runtime.list().find((found) => found.change === id)?.oomKilled) say(`${id}: ${oomKilledNote}`);
    step(`starting the stopped worker ${id}`);
    runtime.start(container);
    return true;
  };

  const pack = (dir: string) => run('tar', ['-c', '--no-xattrs', '-C', dir, '.']);
  const summary = (tools: Tools) =>
    `omp ${tools.omp}, bun ${tools.bun}, ponytail ${tools.ponytail.slice(0, 7)}, snippets ${tools.snippets.slice(0, 7)}`;

  const workerMounts = (repo: string) =>
    [`${toolsVolume}:/opt/tools:ro`, pnpmStore, pnpmCache, corepackCache, `${mirror(repo)}:/mirror:ro`];

  const workers = (): Worker[] => {
    const containers = new Map(runtime.list().map((container) => [container.change, container]));
    return changes().sort((a, b) => `${a.repo}/${a.change}`.localeCompare(`${b.repo}/${b.change}`)).map(({ repo, change }) => {
      const record: RunRecord = JSON.parse(readFileSync(join(runDir(repo, change), 'run.json'), 'utf8'));
      const id = `${repo}/${change}`;
      const container = containers.get(id);
      const state = record.state !== 'running' ? record.state
        : container === undefined ? 'missing' : container.state === 'exited' ? 'stopped' : container.state;
      const oldImage = record.state === 'running' && record.layer !== setup.layer;
      return {
        id, state, age: container?.age, base: record.base, tools: record.tools, toolHistory: record.toolHistory, oldImage,
        oomKilled: record.state === 'running' && container?.oomKilled === true,
        links: record.state === 'running' ? (record.ports ?? []).map(link) : [],
      };
    });
  };

  const sessionTree = (id: string): string => {
    const { record, dir, container } = load(id);
    const tree = scratch('sessions');
    const agent = join(dir, 'agent.tar');
    const archive = record.state === 'running' ? runtime.exec(container, ['sh', '-c', workerAgentFiles])
      : existsSync(agent) ? readFileSync(agent) : Buffer.alloc(0);
    if (archive.length > 0) run('tar', ['-x', '-C', tree], { input: archive, quiet: true });
    return tree;
  };

  const exportChange = (id: string): void => {
    const { record, dir, container, mirror } = load(id);
    const inWorker = (argv: string[]) => runtime.exec(container, argv);
    const dirty = text(inWorker(['git', '-C', '/work', 'status', '--porcelain']));
    if (dirty !== '') throw new Error(`${id} has uncommitted changes; commit or drop them first:\n${dirty}`);
    const range = `${record.base}..HEAD`;
    const commits = text(inWorker(['git', '-C', '/work', 'log', '--oneline', range]));
    if (commits === '') throw new Error(`${id} has no commits since ${record.base.slice(0, 7)}`);
    const bundle = inWorker(['git', '-C', '/work', 'bundle', 'create', '-', range]);
    writeFileSync(join(dir, 'change.bundle'), bundle);
    git(['-C', mirror, 'bundle', 'verify', '--quiet', join(dir, 'change.bundle')]);
    writeFileSync(join(dir, 'change.patch'), inWorker(['git', '-C', '/work', 'format-patch', '--stdout', range]));
    const agent = inWorker(['sh', '-c', workerAgentFiles]);
    if (agent.length > 0) writeFileSync(join(dir, 'agent.tar'), agent);
    say(commits);
  };

  const unsaved = (record: RunRecord, container: string): string | undefined => {
    try {
      const dirty = text(runtime.exec(container, ['git', '-C', '/work', 'status', '--porcelain']));
      const commits = text(runtime.exec(container, ['git', '-C', '/work', 'log', '--oneline', `${record.base}..HEAD`]));
      const lost = [commits && `${commits.split('\n').length} unexported commit(s)`, dirty && 'uncommitted changes'].filter(Boolean);
      return lost.length > 0 ? `It has ${lost.join(' and ')}` : undefined;
    } catch {
      return 'Its worker can\'t be read, so it may hold unexported work';
    }
  };

  const retire = (id: string) => {
    const { record, save, container } = load(id);
    step(`revoking the gateway token of ${id}`);
    revoke(clients, container);
    step(`removing worker ${container}`);
    runtime.removeRelays(`${record.repo}/${record.change}`);
    runtime.remove(container);
    save({ ...record, state: 'finished' });
    say(`${id} retired`);
  };

  const withErrorNote = <T>(note: string, work: () => T): T => {
    try {
      return work();
    } catch (error) {
      throw new Error(`${error instanceof Error ? error.message : String(error)}\n${note}`);
    }
  };

  const verifyChange = (id: string): boolean => {
    const { record, dir, mirror } = load(id);
    fetchMirror(record.repo);
    const main = git(['-C', mirror, 'rev-parse', 'main']);
    const checkout = scratch('verify');
    const runner = `harness-verify-${record.repo}-${record.change}`;
    try {
      git(['clone', '--quiet', mirror, checkout]);
      git(['-C', checkout, 'fetch', '--quiet', join(dir, 'change.bundle'), 'HEAD']);
      git(['-C', checkout, 'switch', '--quiet', '-c', 'candidate', 'FETCH_HEAD']);
      try {
        git(['-C', checkout, 'rebase', '--quiet', 'main'], true);
      } catch {
        throw new Error(`${id} does not rebase cleanly onto main ${main.slice(0, 7)}; start a new change from main`);
      }
      const candidate = git(['-C', checkout, 'rev-parse', 'HEAD']);
      const bundle = join(dir, `candidate-${main}.bundle`);
      git(['-C', checkout, 'bundle', 'create', '--quiet', bundle, 'main..candidate']);
      const whereRebased = `the change rebased onto main is in ${bundle}`;
      const { passed, image } = withErrorNote(whereRebased, () => {
        const environment = environmentAt(checkout, candidate, record.repo);
        runtime.startRunner(runner, environment.image, [pnpmStore, pnpmCache, corepackCache]);
        runtime.exec(runner, ['tar', '-x', '--warning=no-unknown-keyword', '-C', '/work'], pack(checkout));
        return {
          passed: environment.postCreate.every((command) => {
            step(`postCreateCommand: ${shown(command)}`);
            return runtime.passes(runner, argv(command));
          }) && runtime.passes(runner, ['harness-verify']),
          image: runtime.imageId(environment.image),
        };
      });
      const verification: Verification = { candidate, main, image, passed };
      writeFileSync(join(dir, `verify-${main}.json`), `${JSON.stringify(verification, null, 2)}\n`);
      say(`${id} ${passed ? 'passed' : 'failed'} as ${candidate.slice(0, 7)} on main ${main.slice(0, 7)}`);
      if (!passed) say(whereRebased);
      return passed;
    } finally {
      runtime.remove(runner);
      rmSync(checkout, { recursive: true, force: true });
    }
  };

  const checkBranch = (branch?: string) => {
    if (branch === undefined) return;
    try {
      git(['check-ref-format', '--branch', branch], true);
    } catch {
      throw new Error(`${branch} is not a branch name`);
    }
  };

  const publish = (id: string, options: { branch?: string } = {}) => {
    const { record, save, dir, mirror } = load(id);
    fetchMirror(record.repo);
    const main = git(['-C', mirror, 'rev-parse', 'main']);
    const file = join(dir, `verify-${main}.json`);
    const verification: Verification | undefined = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : undefined;
    if (!verification?.passed) {
      throw new Error(`${id} has no passing verification on main ${main.slice(0, 7)}; run harness verify ${id}`);
    }
    const ref = `refs/harness/${record.change}`;
    git(['-C', mirror, 'fetch', '--quiet', join(dir, `candidate-${main}.bundle`), `+candidate:${ref}`]);
    if (git(['-C', mirror, 'rev-parse', ref]) !== verification.candidate) {
      throw new Error(`${id}'s candidate bundle is not the verified commit ${verification.candidate.slice(0, 7)}`);
    }
    checkBranch(options.branch);
    const target = options.branch ? `refs/heads/${options.branch}` : 'refs/heads/main';
    const url = git(['-C', mirror, 'config', 'remote.origin.url']);
    try {
      git(['-C', mirror, 'push', '--quiet', url, `${verification.candidate}:${target}`]);
    } catch {
      throw new Error(options.branch
        ? `${url} refused the push to ${options.branch}; git's message above says why`
        : `${url} refused the push to main; git's message above says why. A repo that takes changes only by pull `
          + `request refuses it: harness publish ${id} --branch <name> pushes to a branch instead`);
    }
    save({ ...record, state: 'published' });
    say(`${id} published ${verification.candidate.slice(0, 7)} to ${target.replace('refs/heads/', '')}`);
  };

  return {
    start(source: RepoSource, options: { from?: string; base?: string; name?: string } = {}): string {
      const { repo } = source;
      const change = options.name ?? fresh();
      const id = `${repo}/${change}`;
      parse(id);
      const dir = runDir(repo, change);
      if (existsSync(dir)) throw new Error(`${id} already exists`);
      if (runtime.state(gateway) !== 'running') throw new Error('the gateway is not running; start it with harness gateway up');
      const author = requireIdentity();
      step(`${existsSync(mirror(repo)) ? 'fetching' : 'cloning'} the mirror of ${repo}`);
      const mirrorPath = fetchMirror(repo, options.from ?? source.from);
      const base = git(['-C', mirrorPath, 'rev-parse', '--verify', `${options.base ?? 'main'}^{commit}`]);
      step('resolving omp, Bun, Ponytail and snippets versions');
      const tools = setup.tools();
      const session = randomUUID();
      const checkout = scratch('start');
      const container = worker(repo, change);
      const environment = environmentAt(mirrorPath, base, repo);
      let admitted = false;
      let ports: Forward[] = [];
      try {
        git(['clone', '--quiet', '--no-checkout', mirrorPath, checkout]);
        git(['-C', checkout, 'switch', '--quiet', '-c', change, base]);
        git(['-C', checkout, 'remote', 'set-url', 'origin', '/mirror']);
        const token = admit(clients, container, setup.models);
        admitted = true;
        runtime.ensureProxy(setup.proxyImage);
        step(`starting worker ${container} at ${base.slice(0, 7)}`);
        runtime.startWorker(container, id, environment.image, workerMounts(repo));
        runtime.exec(container, ['tar', '-x', '--warning=no-unknown-keyword', '-C', '/work'], pack(checkout));
        commitAs(container, author);
        runtime.exec(container, ['sh', '-c', 'mkdir -p "$HOME/.omp/agent" && cat > "$HOME/.omp/agent/models.yml"'], workerModels(token));
        postCreate(container, environment);
        ports = forward(id, container, environment.forwardPorts);
        deliver(container, tools, session);
      } catch (error) {
        if (admitted) revoke(clients, container);
        runtime.removeRelays(id);
        runtime.remove(container);
        throw error;
      } finally {
        rmSync(checkout, { recursive: true, force: true });
      }
      mkdirSync(dir, { recursive: true });
      const record: RunRecord = {
        repo, change, base, image: runtime.imageId(environment.image), layer: setup.layer, ports, session, tools,
        toolHistory: [tools], state: 'running',
      };
      writeFileSync(join(dir, 'run.json'), `${JSON.stringify(record, null, 2)}\n`);
      ompRunning(id, container);
      say(`worker ${id} at ${base.slice(0, 7)}, ${summary(tools)}`);
      return id;
    },

    refresh(id: string) {
      const { record, save, container } = load(id);
      if (record.state !== 'running') throw new Error(`${id} is ${record.state}; only a running worker refreshes`);
      const author = requireIdentity();
      startIfStopped(`${record.repo}/${record.change}`, container);
      commitAs(container, author);
      step(`fetching the mirror of ${record.repo}`);
      const mirrorPath = fetchMirror(record.repo);
      const environment = environmentAt(mirrorPath, 'main', record.repo);
      const image = runtime.imageId(environment.image);
      if (image !== record.image) {
        const omp = runtime.exec(container, ['sh', '-c', 'tar -c -C "$HOME" .omp']);
        runtime.remove(container, { keepVolume: true });
        runtime.startWorker(container, `${record.repo}/${record.change}`, environment.image, workerMounts(record.repo));
        runtime.exec(container, ['sh', '-c', 'tar -x -C "$HOME"'], omp);
        say(`${id} moved to the current worker image; its checkout and omp sessions came along`);
      }
      postCreate(container, environment);
      const ports = forward(`${record.repo}/${record.change}`, container, environment.forwardPorts, record.ports);
      step('resolving omp, Bun, Ponytail and snippets versions');
      const tools = setup.tools();
      deliver(container, tools, record.session);
      save({ ...record, image, layer: setup.layer, ports, tools, toolHistory: [...record.toolHistory, tools] });
      ompRunning(id, container);
      say(`${id} now runs ${summary(tools)}`);
    },

    attach(id: string) {
      const { record, container } = load(id);
      if (record.state !== 'running') throw new Error(`${id} is ${record.state}; only a running worker has a session to attach to`);
      if (startIfStopped(`${record.repo}/${record.change}`, container)) {
        listen(container, record.ports ?? []);
        step(`restarting omp ${record.tools.omp} on its session`);
        runtime.stream(container, ['harness-session', record.session, toolsDir(record.tools)]);
        ompRunning(id, container);
      }
      runtime.attach(container);
    },

    list(): string[] {
      return workers().map(({ id, state, base, oldImage, oomKilled, links }) =>
        `${id}\t${state}${state === 'stopped' ? ` (${stoppedNote})` : ''}${oldImage ? ' (old image: harness refresh moves it)' : ''}`
        + `${oomKilled ? ` (${oomKilledNote})` : ''}\t${base.slice(0, 7)}${links.map((found) => `\t${found}`).join('')}`);
    },

    workers,

    sessions(id: string): string[] {
      const dir = sessionTree(id);
      try {
        return run('find', [dir, '-mindepth', '3', '-maxdepth', '3', '-name', '*.jsonl']).toString('utf8').split('\n')
          .filter(Boolean).map((file) => file.slice(dir.length + 1)).sort();
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },

    transcript(id: string, session: string): Buffer {
      const dir = sessionTree(id);
      try {
        const files = run('find', [dir, '-mindepth', '3', '-maxdepth', '3', '-name', '*.jsonl']).toString('utf8').split('\n');
        if (!files.includes(join(dir, session))) throw new Error(`${id} has no session ${session}`);
        const html = join(dir, 'transcript.html');
        run('omp', ['--export', join(dir, session), html], { quiet: true });
        return readFileSync(html);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },

    finish(id: string, options: { yes?: boolean } = {}) {
      const { record, dir } = load(id);
      if (record.state !== 'running') throw new Error(`${id} is already ${record.state}`);
      exportChange(id);
      say(`${id}'s export is in ${dir}; no checkout has it until harness publish ${id} or harness ship ${id}`);
      if (!options.yes && !setup.confirm(`Retire ${id}? Its worker and token are deleted.`)) {
        say(`${id} kept running`);
        return;
      }
      retire(id);
    },

    discard(id: string, options: { yes?: boolean } = {}) {
      const { record, dir, container } = load(id);
      const risk = record.state === 'running' ? unsaved(record, container)
        : record.state === 'finished' ? 'its export was never published' : undefined;
      if (risk !== undefined && !options.yes && !setup.confirm(`Discard ${id}? ${risk}.`)) {
        say(`${id} kept; harness discard ${id} --yes drops it anyway`);
        return;
      }
      revoke(clients, container);
      runtime.removeRelays(`${record.repo}/${record.change}`);
      if (runtime.state(container) !== undefined) runtime.remove(container);
      rmSync(dir, { recursive: true, force: true });
      say(`${id} discarded`);
    },

    verify(id: string): boolean {
      const { record } = load(id);
      if (record.state === 'running') throw new Error(`${id} is still running; harness finish exports it first`);
      return verifyChange(id);
    },

    publish,

    ship(id: string, options: { branch?: string } = {}): boolean {
      checkBranch(options.branch);
      const { record } = load(id);
      const running = record.state === 'running';
      if (running) exportChange(id);
      if (!verifyChange(id)) {
        say(running ? `${id} kept running, so its agent can fix what failed` : `${id} not published`);
        return false;
      }
      if (running) retire(id);
      publish(id, options);
      return true;
    },
  };
};
