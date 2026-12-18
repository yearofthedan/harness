import { randomInt, randomUUID } from 'node:crypto';
import {
  appendFileSync, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { admit, revoke } from './clients.ts';
import type { CheckedEnvironment, Command, Environment } from './environment.ts';
import { corepackCache, type Forward, gateway, pnpmCache, pnpmStore, portOffset, type Runtime, toolsVolume } from './runtime.ts';
import { type Run, text } from './shell.ts';
import { requestOutput, shipRequests, type ShipRequest, writeAnswer } from './requests.ts';

export type Tools = { omp: string; bun: string; ponytail: string; snippets: string };
export type Plugin = 'ponytail' | 'snippets';

type Setup = {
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
  state: 'running' | 'stuck';
  stuck?: string;
  failures?: number;
};

export type Ship = {
  at: string; head: string; target: string; main: string; result: 'shipped' | 'failed' | 'refused' | 'conflict';
  commit?: string; files?: string[];
};

export type Worker = {
  id: string; repo: string; state: string; stuck?: string; ships: Ship[]; requests: ShipRequest[]; age?: string; base: string;
  tools: Tools; toolHistory: Tools[]; oldImage: boolean; oomKilled: boolean; links: string[];
};

const link = ({ host }: Forward) => `http://127.0.0.1:${host}`;

export const shipped = (ships: Ship[]): string => {
  const done = ships.filter((ship) => ship.result === 'shipped');
  const last = done.at(-1);
  return last === undefined ? '0 ships'
    : `${done.length} ship${done.length === 1 ? '' : 's'}, last ${last.commit?.slice(0, 7)} to ${last.target} at ${last.at}`;
};

export const stoppedNote = 'harness attach starts it';

export const oomKilledNote = 'a process was killed for lack of memory; give the container runtime more memory';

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

type RepoSource = { repo: string; from?: string };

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

  const workerMounts = (repo: string, change: string) => [`${toolsVolume}:/opt/tools:ro`, pnpmStore, pnpmCache, corepackCache,
    `${mirror(repo)}:/mirror:ro`, `${join(runDir(repo, change), 'out')}:/harness/out`,
    `${join(runDir(repo, change), 'in')}:/harness/in:ro`];

  const workers = (): Worker[] => {
    const containers = new Map(runtime.list().map((container) => [container.change, container]));
    return changes().sort((a, b) => `${a.repo}/${a.change}`.localeCompare(`${b.repo}/${b.change}`)).map(({ repo, change }) => {
      const record: RunRecord = JSON.parse(readFileSync(join(runDir(repo, change), 'run.json'), 'utf8'));
      const id = `${repo}/${change}`;
      const container = containers.get(id);
      const state = record.state === 'stuck' ? 'stuck'
        : container === undefined ? 'missing' : container.state === 'exited' ? 'stopped' : container.state;
      return {
        id, repo, state, stuck: record.stuck, ships: shipLog(runDir(repo, change)), requests: shipRequests(runDir(repo, change)),
        age: container?.age, base: record.base,
        tools: record.tools, toolHistory: record.toolHistory, oldImage: record.layer !== setup.layer,
        oomKilled: container?.oomKilled === true, links: (record.ports ?? []).map(link),
      };
    });
  };

  const sessionTree = (id: string): string => {
    const { container } = load(id);
    const tree = scratch('sessions');
    const archive = runtime.state(container) === 'running' ? runtime.exec(container, ['sh', '-c', workerAgentFiles])
      : Buffer.alloc(0);
    if (archive.length > 0) run('tar', ['-x', '-C', tree], { input: archive, quiet: true });
    return tree;
  };

  const withErrorNote = <T>(note: string, work: () => T): T => {
    try {
      return work();
    } catch (error) {
      throw new Error(`${error instanceof Error ? error.message : String(error)}\n${note}`);
    }
  };

  const shipLog = (dir: string): Ship[] => {
    const file = join(dir, 'log.jsonl');
    if (!existsSync(file)) return [];
    return readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line) as Ship);
  };

  const unsaved = (record: RunRecord, dir: string, container: string): string | undefined => {
    try {
      const dirty = text(runtime.exec(container, ['git', '-C', '/work', 'status', '--porcelain']));
      const head = text(runtime.exec(container, ['git', '-C', '/work', 'rev-parse', 'HEAD']));
      const carried = head === record.base || shipLog(dir).some((ship) => ship.result === 'shipped' && ship.head === head);
      const lost = [!carried && 'unshipped commits', dirty && 'uncommitted changes'].filter(Boolean);
      return lost.length > 0 ? `It has ${lost.join(' and ')}` : undefined;
    } catch {
      return 'Its worker can\'t be read, so it may hold unshipped commits';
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

  const exportHead = (id: string): string => {
    const { dir, container, mirror } = load(id);
    const inWorker = (argv: string[]) => runtime.exec(container, argv);
    const dirty = text(inWorker(['git', '-C', '/work', 'status', '--porcelain']));
    if (dirty !== '') throw new Error(`${id} has uncommitted changes; commit or drop them first:\n${dirty}`);
    const commits = text(inWorker(['git', '-C', '/work', 'log', '--oneline', 'origin/main..HEAD']));
    if (commits === '') throw new Error(`${id}'s commits are all on main already; commit something to ship`);
    const bundle = join(dir, 'head.bundle');
    writeFileSync(bundle, inWorker(['git', '-C', '/work', 'bundle', 'create', '-', 'HEAD', '^origin/main']));
    git(['-C', mirror, 'bundle', 'verify', '--quiet', bundle]);
    say(commits);
    return text(inWorker(['git', '-C', '/work', 'rev-parse', 'HEAD']));
  };

  type Candidate = { main: string; commit: string } | { main: string; conflicts: string[] };

  const rebased = (checkout: string, bundle: string, mirror: string): Candidate => {
    git(['clone', '--quiet', mirror, checkout]);
    const main = git(['-C', checkout, 'rev-parse', 'main']);
    git(['-C', checkout, 'fetch', '--quiet', bundle, 'HEAD']);
    git(['-C', checkout, 'switch', '--quiet', '-c', 'candidate', 'FETCH_HEAD']);
    try {
      git(['-C', checkout, 'rebase', '--quiet', 'main'], true);
    } catch {
      const conflicts = git(['-C', checkout, 'diff', '--name-only', '--diff-filter=U']).split('\n').filter(Boolean);
      return { main, conflicts };
    }
    return { main, commit: git(['-C', checkout, 'rev-parse', 'HEAD']) };
  };

  const passes = (id: string, checkout: string, commit: string, repo: string): boolean => {
    const runner = `harness-verify-${id.replace('/', '-')}`;
    try {
      const environment = environmentAt(checkout, commit, repo);
      runtime.startRunner(runner, environment.image, [pnpmStore, pnpmCache, corepackCache]);
      runtime.exec(runner, ['tar', '-x', '--warning=no-unknown-keyword', '-C', '/work'], pack(checkout));
      return environment.postCreate.every((command) => {
        step(`postCreateCommand: ${shown(command)}`);
        return runtime.passes(runner, argv(command));
      }) && runtime.passes(runner, ['harness-verify']);
    } finally {
      runtime.remove(runner);
    }
  };

  const pushed = (mirror: string, commit: string, branch: string | undefined, lease: string): boolean => {
    const url = git(['-C', mirror, 'config', 'remote.origin.url']);
    const args = branch === undefined
      ? [`${commit}:refs/heads/main`]
      : [`--force-with-lease=refs/heads/${branch}:${lease}`, `${commit}:refs/heads/${branch}`];
    try {
      git(['-C', mirror, 'push', '--quiet', url, ...args]);
      return true;
    } catch {
      return false;
    }
  };

  type Outcome = { result: 'shipped'; commit: string; main: string } | { result: 'nothing'; main: string }
    | { result: 'failed'; reason: string } | { result: 'stuck'; reason: string };

  const attempt = (id: string, head: string, options: { branch?: string }): Outcome => {
    const { record, save, dir, mirror } = load(id);
    const target = options.branch ?? 'main';
    const candidate = join(dir, 'candidate.bundle');
    let failures = record.failures ?? 0;
    const log = (ship: Omit<Ship, 'at' | 'head' | 'target'>) =>
      appendFileSync(join(dir, 'log.jsonl'), `${JSON.stringify({ at: new Date().toISOString(), head, target, ...ship })}\n`);
    const failed = (reason: string, stuck: boolean): Outcome => {
      failures += 1;
      if (stuck || failures >= 2) {
        save({ ...record, state: 'stuck', stuck: reason, failures });
        say(`${id} is stuck: ${reason}`);
        return { result: 'stuck', reason };
      }
      save({ ...record, failures });
      say(`${id} not shipped: ${reason}`);
      return { result: 'failed', reason };
    };
    for (;;) {
      step(`fetching the mirror of ${record.repo}`);
      fetchMirror(record.repo);
      const checkout = scratch('ship');
      try {
        const rebase = rebased(checkout, join(dir, 'head.bundle'), mirror);
        const { main } = rebase;
        if ('conflicts' in rebase) {
          log({ main, result: 'conflict', files: rebase.conflicts });
          return failed(`rebase onto main ${main.slice(0, 7)} conflicts in ${rebase.conflicts.join(', ')}`, true);
        }
        const { commit } = rebase;
        if (commit === main) {
          say(`${id}'s commits are already on main ${main.slice(0, 7)}; nothing to push`);
          return { result: 'nothing', main };
        }
        git(['-C', checkout, 'bundle', 'create', '--quiet', candidate, 'main..candidate']);
        const whereRebased = `the change rebased onto main is in ${candidate}`;
        step(`checking ${commit.slice(0, 7)} on main ${main.slice(0, 7)}`);
        if (!withErrorNote(whereRebased, () => passes(id, checkout, commit, record.repo))) {
          log({ main, result: 'failed', commit });
          say(whereRebased);
          return failed(`the check failed on ${commit.slice(0, 7)}, main ${main.slice(0, 7)}`, false);
        }
        const lease = shipLog(dir).findLast((ship) => ship.result === 'shipped' && ship.target === target)?.commit ?? '';
        git(['-C', mirror, 'fetch', '--quiet', candidate, `+candidate:refs/harness/${record.change}`]);
        step(`pushing ${commit.slice(0, 7)} to ${target}`);
        if (!pushed(mirror, commit, options.branch, lease)) {
          log({ main, result: 'refused', commit });
          const reason = options.branch
            ? `${options.branch} refused the push; git printed why when ship ran`
            : `main refused the push; git printed why when ship ran. A repo that takes changes only by pull request `
              + `refuses pushes to main: harness ship ${id} --branch <name> pushes to a branch`;
          if (failures === 0 && options.branch === undefined) {
            failures = 1;
            say(`${id}: main refused the push; rebasing and checking again`);
            continue;
          }
          return failed(reason, false);
        }
        log({ main, result: 'shipped', commit });
        rmSync(candidate, { force: true });
        fetchMirror(record.repo);
        const { stuck: _cleared, ...rest } = record;
        save({ ...rest, state: 'running', failures: 0 });
        say(`${id} shipped ${commit.slice(0, 7)} to ${target}`);
        return { result: 'shipped', commit, main };
      } finally {
        rmSync(checkout, { recursive: true, force: true });
      }
    }
  };

  const requestLimit = 4096;

  const request = (id: string, n: number): { head: string; done: boolean } => {
    const { dir, mirror } = load(id);
    const regular = (path: string) => existsSync(path) && lstatSync(path).isFile();
    const json = join(dir, 'out', `${n}.json`);
    const given = join(dir, 'out', `${n}.bundle`);
    if (!regular(json) || lstatSync(json).size > requestLimit) throw new Error(`${id} request ${n}: ${n}.json must be a regular file of at most ${requestLimit} bytes`);
    const body: unknown = JSON.parse(readFileSync(json, 'utf8'));
    const done = typeof body === 'object' && body !== null && 'done' in body && body.done === true;
    if (!regular(given)) {
      if (done) return { head: '', done };
      throw new Error(`${id} request ${n} has no ${n}.bundle`);
    }
    const bundle = join(dir, 'head.bundle');
    copyFileSync(given, bundle);
    git(['-C', mirror, 'bundle', 'verify', '--quiet', bundle]);
    const head = git(['bundle', 'list-heads', bundle, 'HEAD']).split(' ')[0] ?? '';
    if (!/^[0-9a-f]{40}$/.test(head)) throw new Error(`${id} request ${n}'s bundle has no HEAD`);
    return { head, done };
  };

  const answer = (id: string, n: number, body: Record<string, unknown>) => writeAnswer(join(load(id).dir, 'in'), n, body);

  const retire = (id: string) => {
    const { record, dir, container } = load(id);
    const history = join(home, 'history', record.repo, record.change);
    mkdirSync(history, { recursive: true });
    step(`keeping the agent's lessons, sessions and ship log in ${history}`);
    const agent = runtime.exec(container, ['sh', '-c', workerAgentFiles]);
    if (agent.length > 0) writeFileSync(join(history, 'agent.tar'), agent);
    if (existsSync(join(dir, 'log.jsonl'))) copyFileSync(join(dir, 'log.jsonl'), join(history, 'log.jsonl'));
    revoke(clients, container);
    runtime.removeRelays(id);
    runtime.remove(container);
    rmSync(dir, { recursive: true, force: true });
    say(`${id} is done: its worker, token and run are removed`);
  };

  const ship = (given: string, options: { branch?: string; request?: number } = {}): boolean => {
    checkBranch(options.branch);
    const { record } = load(given);
    const id = `${record.repo}/${record.change}`;
    const n = options.request;
    const shippedOrNothing = (outcome: Outcome) => outcome.result === 'shipped' || outcome.result === 'nothing';
    if (n === undefined) return shippedOrNothing(attempt(id, exportHead(id), options));
    let asked: { head: string; done: boolean };
    try {
      asked = request(id, n);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      answer(id, n, { result: 'failed', reason });
      throw error;
    }
    const outcome: Outcome = asked.head === '' ? { result: 'nothing', main: '' } : attempt(id, asked.head, options);
    if (asked.done && shippedOrNothing(outcome)) {
      answer(id, n, { ...outcome, result: 'done' });
      retire(id);
      return true;
    }
    answer(id, n, outcome);
    return shippedOrNothing(outcome);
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
        mkdirSync(join(dir, 'out'), { recursive: true });
        mkdirSync(join(dir, 'in'), { recursive: true });
        runtime.startWorker(container, id, environment.image, workerMounts(repo, change));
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
        rmSync(dir, { recursive: true, force: true });
        throw error;
      } finally {
        rmSync(checkout, { recursive: true, force: true });
      }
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
      const { record, save, container, dir } = load(id);
      const author = requireIdentity();
      startIfStopped(`${record.repo}/${record.change}`, container);
      commitAs(container, author);
      step(`fetching the mirror of ${record.repo}`);
      const mirrorPath = fetchMirror(record.repo);
      const environment = environmentAt(mirrorPath, 'main', record.repo);
      const image = runtime.imageId(environment.image);
      const outbox = existsSync(join(dir, 'out'));
      if (image !== record.image || !outbox) {
        const omp = runtime.exec(container, ['sh', '-c', 'tar -c -C "$HOME" .omp']);
        mkdirSync(join(dir, 'out'), { recursive: true });
        mkdirSync(join(dir, 'in'), { recursive: true });
        runtime.remove(container, { keepVolume: true });
        runtime.startWorker(container, `${record.repo}/${record.change}`, environment.image, workerMounts(record.repo, record.change));
        runtime.exec(container, ['sh', '-c', 'tar -x -C "$HOME"'], omp);
        say(`${id} moved to a new container on the current worker image; its checkout and omp sessions came along`);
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
      if (startIfStopped(`${record.repo}/${record.change}`, container)) {
        listen(container, record.ports ?? []);
        step(`restarting omp ${record.tools.omp} on its session`);
        runtime.stream(container, ['harness-session', record.session, toolsDir(record.tools)]);
        ompRunning(id, container);
      }
      runtime.attach(container);
    },

    list(): string[] {
      return workers().map(({ id, state, stuck, ships, oldImage, oomKilled, links }) =>
        `${id}\t${state}${stuck ? `: ${stuck}` : ''}${state === 'stopped' ? ` (${stoppedNote})` : ''}`
        + `${oldImage ? ' (old image: harness refresh moves it)' : ''}${oomKilled ? ` (${oomKilledNote})` : ''}`
        + `\t${shipped(ships)}${links.map((found) => `\t${found}`).join('')}`);
    },

    workers,

    requestOutput(id: string, n: number): string | undefined {
      return requestOutput(load(id).dir, n);
    },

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

    discard(id: string, options: { yes?: boolean } = {}) {
      const { record, dir, container } = load(id);
      const risk = unsaved(record, dir, container);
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

    ship,

    retire,
  };
};
