import { randomInt, randomUUID } from 'node:crypto';
import { copyFileSync, existsSync, lstatSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CheckedEnvironment, Command, Environment } from './environment.ts';
import { corepackCache, gateway, pnpmCache, pnpmStore, portOffset, type Runtime, toolsVolume } from './runtime.ts';
import type { Run } from './shell.ts';
import { requestOutput, shipRequests, type ShipRequest, writeAnswer } from './requests.ts';
import { type ChangeId, freeName, parseChangeId, type RepoSource } from './domain/change.ts';
import {
  afterFailure, afterShip, alreadyShipped, type Forward, leaseFor, retriesRefusedPush, type RunRecord, type Ship, shipped, type Tools,
  workerState,
} from './domain/run.ts';
import type { WorkerTokens } from './ports/worker-tokens.ts';
import type { Git } from './ports/git.ts';
import type { RunStore } from './ports/runs.ts';

export type Plugin = 'ponytail' | 'snippets';

type Setup = {
  run: Run;
  tools: () => Tools;
  archive: (plugin: Plugin, ref: string) => Buffer;
  runtime: Runtime;
  git: Git;
  tokens: WorkerTokens;
  runs: RunStore;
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

export type Worker = {
  id: string; repo: string; state: string; stuck?: string; ships: Ship[]; requests: ShipRequest[]; age?: string; base: string;
  tools: Tools; toolHistory: Tools[]; oldImage: boolean; oomKilled: boolean; links: string[];
};

const link = ({ host }: Forward) => `http://127.0.0.1:${host}`;

export const stoppedNote = 'harness attach starts it';

export const oomKilledNote = 'a process was killed for lack of memory; give the container runtime more memory';

export const stepPrefix = '… ';

const workerAgentFiles =
  'cd "$HOME/.omp/agent" 2>/dev/null || exit 0; set -- $(ls -d lessons sessions implement 2>/dev/null); [ $# -eq 0 ] || tar -c "$@"';

export const harness = (setup: Setup) => {
  const { run, runtime, git, tokens, runs, say } = setup;
  const step = (text: string) => say(`${stepPrefix}${text}`);
  const worker = ({ repo, change }: ChangeId) => `harness-${repo}-${change}`;
  const changes = () => runs.changes();

  const resolve = (id: string) => {
    if (id === '') throw new Error('name a change: harness list shows them');
    if (id.includes('/')) return parseChangeId(id);
    const found = changes().filter(({ change }) => change === id);
    if (found.length === 1 && found[0]) return found[0];
    if (found.length > 1) throw new Error(`${id} names a change in ${found.map(({ repo }) => repo).join(' and ')}: write <repo>/${id}`);
    throw new Error(`no change called ${id}; harness list shows them`);
  };

  const fresh = (): string => freeName(new Set(changes().map(({ change }) => change)), randomInt);

  const load = (id: string) => {
    const changeId = resolve(id);
    const record = runs.read(changeId);
    if (record === undefined) throw new Error(`no change called ${id}; harness list shows them`);
    const save = (next: RunRecord) => runs.write(next);
    return { record, save, changeId, dir: runs.dir(changeId), container: worker(changeId), mirror: git.mirrorPath(changeId.repo) };
  };

  const scratch = (prefix: string) => mkdtempSync(join(tmpdir(), `harness-${prefix}-`));

  const environmentAt = (repository: string, rev: string, repo: string): Environment => {
    const workspace = scratch('environment');
    try {
      run('tar', ['-x', '-C', workspace], { input: git.archive(repository, rev), quiet: true });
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
    const report = runtime.output(container, ['harness-omp-alive']);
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

  const workerMounts = (changeId: ChangeId) => [`${toolsVolume}:/opt/tools:ro`, pnpmStore, pnpmCache, corepackCache,
    `${git.mirrorPath(changeId.repo)}:/mirror:ro`, `${runs.outbox(changeId)}:/harness/out`,
    `${runs.inbox(changeId)}:/harness/in:ro`];

  const workers = (): Worker[] => {
    const containers = new Map(runtime.list().map((container) => [container.change, container]));
    return changes().sort((a, b) => `${a.repo}/${a.change}`.localeCompare(`${b.repo}/${b.change}`)).flatMap((changeId) => {
      const record = runs.read(changeId);
      if (record === undefined) return [];
      const { repo } = changeId;
      const id = `${repo}/${changeId.change}`;
      const container = containers.get(id);
      const state = workerState(record, container);
      return {
        id, repo, state, stuck: record.stuck, ships: runs.ships(changeId), requests: shipRequests(runs.dir(changeId)),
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

  const unsaved = (record: RunRecord, container: string): string | undefined => {
    try {
      const dirty = runtime.output(container, ['git', '-C', '/work', 'status', '--porcelain']);
      const head = runtime.output(container, ['git', '-C', '/work', 'rev-parse', 'HEAD']);
      const lost = [!alreadyShipped(record, runs.ships(record), head) && 'unshipped commits', dirty && 'uncommitted changes'].filter(Boolean);
      return lost.length > 0 ? `It has ${lost.join(' and ')}` : undefined;
    } catch {
      return 'Its worker can\'t be read, so it may hold unshipped commits';
    }
  };

  const checkBranch = (branch?: string) => {
    if (branch === undefined) return;
    if (!git.isBranchName(branch)) throw new Error(`${branch} is not a branch name`);
  };

  const exportHead = (id: string): string => {
    const { dir, container, mirror } = load(id);
    const dirty = runtime.output(container, ['git', '-C', '/work', 'status', '--porcelain']);
    if (dirty !== '') throw new Error(`${id} has uncommitted changes; commit or drop them first:\n${dirty}`);
    const commits = runtime.output(container, ['git', '-C', '/work', 'log', '--oneline', 'origin/main..HEAD']);
    if (commits === '') throw new Error(`${id}'s commits are all on main already; commit something to ship`);
    const bundle = join(dir, 'head.bundle');
    writeFileSync(bundle, runtime.exec(container, ['git', '-C', '/work', 'bundle', 'create', '-', 'HEAD', '^origin/main']));
    git.verifyBundle(mirror, bundle);
    say(commits);
    return runtime.output(container, ['git', '-C', '/work', 'rev-parse', 'HEAD']);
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

  type Outcome = { result: 'shipped'; commit: string; main: string } | { result: 'nothing'; main: string }
    | { result: 'failed'; reason: string } | { result: 'stuck'; reason: string };

  const attempt = (id: string, head: string, options: { branch?: string }): Outcome => {
    const { record, save, changeId, dir, mirror } = load(id);
    const target = options.branch ?? 'main';
    const candidate = join(dir, 'candidate.bundle');
    let failures = record.failures ?? 0;
    const log = (ship: Omit<Ship, 'at' | 'head' | 'target'>) =>
      runs.logShip(changeId, { at: new Date().toISOString(), head, target, ...ship });
    const failed = (reason: string, conflict: boolean): Outcome => {
      const next = afterFailure(record, failures, reason, conflict);
      save(next);
      if (next.state === 'stuck') {
        say(`${id} is stuck: ${reason}`);
        return { result: 'stuck', reason };
      }
      say(`${id} not shipped: ${reason}`);
      return { result: 'failed', reason };
    };
    for (;;) {
      step(`fetching the mirror of ${record.repo}`);
      git.fetchMirror(record.repo);
      const checkout = scratch('ship');
      try {
        const rebase = git.rebaseOntoMain(mirror, join(dir, 'head.bundle'), checkout);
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
        git.bundleCandidate(checkout, candidate);
        const whereRebased = `the change rebased onto main is in ${candidate}`;
        step(`checking ${commit.slice(0, 7)} on main ${main.slice(0, 7)}`);
        if (!withErrorNote(whereRebased, () => passes(id, checkout, commit, record.repo))) {
          log({ main, result: 'failed', commit });
          say(whereRebased);
          return failed(`the check failed on ${commit.slice(0, 7)}, main ${main.slice(0, 7)}`, false);
        }
        const lease = leaseFor(runs.ships(changeId), target);
        git.keepCandidate(mirror, candidate, record.change);
        step(`pushing ${commit.slice(0, 7)} to ${target}`);
        if (!git.pushed(mirror, commit, options.branch, lease)) {
          log({ main, result: 'refused', commit });
          const reason = options.branch
            ? `${options.branch} refused the push; git printed why when ship ran`
            : `main refused the push; git printed why when ship ran. A repo that takes changes only by pull request `
              + `refuses pushes to main: harness ship ${id} --branch <name> pushes to a branch`;
          if (retriesRefusedPush(failures, options.branch)) {
            failures = 1;
            say(`${id}: main refused the push; rebasing and checking again`);
            continue;
          }
          return failed(reason, false);
        }
        log({ main, result: 'shipped', commit });
        rmSync(candidate, { force: true });
        git.fetchMirror(record.repo);
        save(afterShip(record));
        say(`${id} shipped ${commit.slice(0, 7)} to ${target}`);
        return { result: 'shipped', commit, main };
      } finally {
        rmSync(checkout, { recursive: true, force: true });
      }
    }
  };

  const requestLimit = 4096;

  const request = (id: string, n: number): { head: string; done: boolean } => {
    const { dir, changeId, mirror } = load(id);
    const regular = (path: string) => existsSync(path) && lstatSync(path).isFile();
    const json = join(runs.outbox(changeId), `${n}.json`);
    const given = join(runs.outbox(changeId), `${n}.bundle`);
    if (!regular(json) || lstatSync(json).size > requestLimit) throw new Error(`${id} request ${n}: ${n}.json must be a regular file of at most ${requestLimit} bytes`);
    const body: unknown = JSON.parse(readFileSync(json, 'utf8'));
    const done = typeof body === 'object' && body !== null && 'done' in body && body.done === true;
    if (!regular(given)) {
      if (done) return { head: '', done };
      throw new Error(`${id} request ${n} has no ${n}.bundle`);
    }
    const bundle = join(dir, 'head.bundle');
    copyFileSync(given, bundle);
    git.verifyBundle(mirror, bundle);
    const head = git.bundleHead(bundle);
    if (!/^[0-9a-f]{40}$/.test(head)) throw new Error(`${id} request ${n}'s bundle has no HEAD`);
    return { head, done };
  };

  const answer = (id: string, n: number, body: Record<string, unknown>) => writeAnswer(runs.inbox(load(id).changeId), n, body);

  const retire = (id: string) => {
    const { changeId, container } = load(id);
    const history = runs.keepHistory(changeId, runtime.exec(container, ['sh', '-c', workerAgentFiles]));
    say(`${id}'s agent lessons, sessions and ship log are in ${history}`);
    tokens.revoke(container);
    runtime.removeRelays(id);
    runtime.remove(container);
    runs.remove(changeId);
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
      const changeId = parseChangeId(id);
      if (runs.exists(changeId)) throw new Error(`${id} already exists`);
      if (runtime.state(gateway) !== 'running') throw new Error('the gateway is not running; start it with harness gateway up');
      const author = requireIdentity();
      step(`${git.hasMirror(repo) ? 'fetching' : 'cloning'} the mirror of ${repo}`);
      const mirrorPath = git.fetchMirror(repo, options.from ?? source.from);
      const base = git.commitOf(mirrorPath, options.base ?? 'main');
      step('resolving omp, Bun, Ponytail and snippets versions');
      const tools = setup.tools();
      const session = randomUUID();
      const checkout = scratch('start');
      const container = worker(changeId);
      const environment = environmentAt(mirrorPath, base, repo);
      let admitted = false;
      let ports: Forward[] = [];
      try {
        git.cloneOnBranch(mirrorPath, checkout, change, base);
        const token = tokens.admit(container, setup.models);
        admitted = true;
        runtime.ensureProxy(setup.proxyImage);
        step(`starting worker ${container} at ${base.slice(0, 7)}`);
        runs.makeInboxAndOutbox(changeId);
        runtime.startWorker(container, id, environment.image, workerMounts(changeId));
        runtime.exec(container, ['tar', '-x', '--warning=no-unknown-keyword', '-C', '/work'], pack(checkout));
        commitAs(container, author);
        runtime.exec(container, ['sh', '-c', 'mkdir -p "$HOME/.omp/agent" && cat > "$HOME/.omp/agent/models.yml"'], workerModels(token));
        postCreate(container, environment);
        ports = forward(id, container, environment.forwardPorts);
        deliver(container, tools, session);
      } catch (error) {
        if (admitted) tokens.revoke(container);
        runtime.removeRelays(id);
        runtime.remove(container);
        runs.remove(changeId);
        throw error;
      } finally {
        rmSync(checkout, { recursive: true, force: true });
      }
      const record: RunRecord = {
        repo, change, base, image: runtime.imageId(environment.image), layer: setup.layer, ports, session, tools,
        toolHistory: [tools], state: 'running',
      };
      runs.write(record);
      ompRunning(id, container);
      say(`worker ${id} at ${base.slice(0, 7)}, ${summary(tools)}`);
      return id;
    },

    refresh(id: string) {
      const { record, save, changeId, container } = load(id);
      const author = requireIdentity();
      startIfStopped(`${record.repo}/${record.change}`, container);
      commitAs(container, author);
      step(`fetching the mirror of ${record.repo}`);
      const mirrorPath = git.fetchMirror(record.repo);
      const environment = environmentAt(mirrorPath, 'main', record.repo);
      const image = runtime.imageId(environment.image);
      if (image !== record.image || !runs.hasOutbox(changeId)) {
        const omp = runtime.exec(container, ['sh', '-c', 'tar -c -C "$HOME" .omp']);
        runs.makeInboxAndOutbox(changeId);
        runtime.remove(container, { keepVolume: true });
        runtime.startWorker(container, `${record.repo}/${record.change}`, environment.image, workerMounts(changeId));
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
      const { record, changeId, container } = load(id);
      const risk = unsaved(record, container);
      if (risk !== undefined && !options.yes && !setup.confirm(`Discard ${id}? ${risk}.`)) {
        say(`${id} kept; harness discard ${id} --yes drops it anyway`);
        return;
      }
      tokens.revoke(container);
      runtime.removeRelays(`${record.repo}/${record.change}`);
      if (runtime.state(container) !== undefined) runtime.remove(container);
      runs.remove(changeId);
      say(`${id} discarded`);
    },

    ship,

    retire,
  };
};
