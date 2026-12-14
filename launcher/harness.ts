import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { admit, revoke, sha256 } from './clients.ts';
import { gateway, pnpmStore, type Runtime, toolsVolume } from './runtime.ts';
import { type Run, text } from './shell.ts';

export type Tools = { omp: string; bun: string; ponytail: string; devSkills: string };
export type Plugin = 'ponytail' | 'snippets';

export type Setup = {
  run: Run;
  tools: () => Tools;
  archive: (plugin: Plugin, ref: string) => Buffer;
  runtime: Runtime;
  home: string;
  models: string[];
  workerImage: string;
  proxyImage: string;
  confirm: (question: string) => boolean;
  say: (line: string) => void;
};

type RunRecord = {
  repo: string;
  change: string;
  base: string;
  image: string;
  session: string;
  tools: Tools;
  toolHistory: Tools[];
  state: 'running' | 'finished' | 'published';
  bundleSha256?: string;
};

type Verification = { candidate: string; main: string; image: string; passed: boolean };

const name = /^[a-z0-9][a-z0-9._-]*$/;

export const parse = (id: string): { repo: string; change: string } => {
  const [repo = '', change = '', ...rest] = id.split('/');
  if (!name.test(repo) || !name.test(change) || rest.length > 0) {
    throw new Error(`${id} is not a change: write <repo>/<change>, lowercase letters, digits, dots and dashes`);
  }
  return { repo, change };
};

const workerAgentFiles =
  'cd "$HOME/.omp/agent" 2>/dev/null || exit 0; set -- $(ls -d lessons sessions implement-next 2>/dev/null); [ $# -eq 0 ] || tar -c "$@"';

export const harness = (setup: Setup) => {
  const { run, runtime, home, say } = setup;
  const git = (args: string[], quiet = false) => text(run('git', args, { quiet }));
  const mirror = (repo: string) => join(home, 'mirrors', `${repo}.git`);
  const clients = join(home, 'gateway', 'clients.json');
  const runDir = (repo: string, change: string) => join(home, 'runs', repo, change);
  const worker = (repo: string, change: string) => `harness-${repo}-${change}`;

  const load = (id: string) => {
    const { repo, change } = parse(id);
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

  const workerModels = (token: string) =>
    `providers:\n  harness:\n    transport: pi-native\n    baseUrl: http://${gateway}:4000\n    apiKey: ${token}\n`;

  const toolsDir = (tools: Tools) => `omp-${tools.omp}-bun-${tools.bun}`;

  const deliver = (container: string, tools: Tools, session: string) => {
    runtime.installTools(setup.workerImage, ['harness-tools', tools.bun, tools.omp]);
    const unpack = (plugin: Plugin, ref: string) =>
      runtime.exec(container, ['sh', '-c', `rm -rf "$HOME/${plugin}" && mkdir -p "$HOME/${plugin}" && tar -x -C "$HOME/${plugin}"`],
        setup.archive(plugin, ref));
    unpack('ponytail', tools.ponytail);
    unpack('snippets', tools.devSkills);
    runtime.exec(container, ['harness-session', session, toolsDir(tools)]);
  };

  const pack = (dir: string) => run('tar', ['-c', '--no-xattrs', '-C', dir, '.']);
  const summary = (tools: Tools) =>
    `omp ${tools.omp}, bun ${tools.bun}, ponytail ${tools.ponytail.slice(0, 7)}, dev-skills ${tools.devSkills.slice(0, 7)}`;

  return {
    start(id: string, options: { from?: string; base?: string } = {}) {
      const { repo, change } = parse(id);
      const dir = runDir(repo, change);
      if (existsSync(dir)) throw new Error(`${id} already exists`);
      if (runtime.state(gateway) !== 'running') throw new Error('the gateway is not running; start it with harness gateway up');
      const source = fetchMirror(repo, options.from);
      const base = git(['-C', source, 'rev-parse', '--verify', `${options.base ?? 'main'}^{commit}`]);
      const tools = setup.tools();
      const session = randomUUID();
      const checkout = scratch('start');
      const container = worker(repo, change);
      let admitted = false;
      try {
        git(['clone', '--quiet', '--no-checkout', source, checkout]);
        git(['-C', checkout, 'switch', '--quiet', '-c', change, base]);
        git(['-C', checkout, 'remote', 'remove', 'origin']);
        const token = admit(clients, container, setup.models);
        admitted = true;
        runtime.ensureProxy(setup.proxyImage);
        runtime.startWorker(container, id, setup.workerImage, [`${toolsVolume}:/opt/tools:ro`, pnpmStore]);
        runtime.exec(container, ['tar', '-x', '--warning=no-unknown-keyword', '-C', '/work'], pack(checkout));
        runtime.exec(container, ['sh', '-c', 'mkdir -p "$HOME/.omp/agent" && cat > "$HOME/.omp/agent/models.yml"'], workerModels(token));
        deliver(container, tools, session);
      } catch (error) {
        if (admitted) revoke(clients, container);
        runtime.remove(container);
        throw error;
      } finally {
        rmSync(checkout, { recursive: true, force: true });
      }
      mkdirSync(dir, { recursive: true });
      const record: RunRecord = {
        repo, change, base, image: runtime.imageId(setup.workerImage), session, tools, toolHistory: [tools], state: 'running',
      };
      writeFileSync(join(dir, 'run.json'), `${JSON.stringify(record, null, 2)}\n`);
      say(`worker ${id} at ${base.slice(0, 7)}, ${summary(tools)}`);
    },

    refresh(id: string) {
      const { record, save, container } = load(id);
      if (record.state !== 'running') throw new Error(`${id} is ${record.state}; only a running worker refreshes`);
      const tools = setup.tools();
      deliver(container, tools, record.session);
      save({ ...record, tools, toolHistory: [...record.toolHistory, tools] });
      say(`${id} now runs ${summary(tools)}`);
    },

    attach(id: string) {
      runtime.attach(load(id).container);
    },

    list(): string[] {
      const states = new Map(runtime.list().map(({ change, state }) => [change, state]));
      const root = join(home, 'runs');
      if (!existsSync(root)) return [];
      return run('find', [root, '-name', 'run.json']).toString('utf8').split('\n').filter(Boolean).sort().map((file) => {
        const record: RunRecord = JSON.parse(readFileSync(file, 'utf8'));
        const id = `${record.repo}/${record.change}`;
        const state = record.state === 'running' ? (states.get(id) ?? 'missing') : record.state;
        return `${id}\t${state}\t${record.base.slice(0, 7)}`;
      });
    },

    finish(id: string, options: { yes?: boolean } = {}) {
      const { record, save, dir, container, mirror } = load(id);
      if (record.state !== 'running') throw new Error(`${id} is already ${record.state}`);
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
      const digest = sha256(bundle.toString('latin1'));
      say(commits);
      say(`change.bundle sha256 ${digest}`);
      if (!options.yes && !setup.confirm(`Retire ${id}? Its worker and token are deleted.`)) {
        say(`${id} kept running; its export is in ${dir}`);
        return;
      }
      revoke(clients, container);
      runtime.remove(container);
      save({ ...record, state: 'finished', bundleSha256: digest });
      say(`${id} retired`);
    },

    verify(id: string): boolean {
      const { record, dir, mirror } = load(id);
      if (record.state === 'running') throw new Error(`${id} is still running; harness finish exports it first`);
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
        git(['-C', checkout, 'bundle', 'create', '--quiet', join(dir, `candidate-${main}.bundle`), 'main..candidate']);
        runtime.startRunner(runner, setup.workerImage, [pnpmStore]);
        runtime.exec(runner, ['tar', '-x', '--warning=no-unknown-keyword', '-C', '/work'], pack(checkout));
        const passed = runtime.passes(runner, ['harness-verify']);
        const verification: Verification = { candidate, main, image: runtime.imageId(setup.workerImage), passed };
        writeFileSync(join(dir, `verify-${main}.json`), `${JSON.stringify(verification, null, 2)}\n`);
        say(`${id} ${passed ? 'passed' : 'failed'} as ${candidate.slice(0, 7)} on main ${main.slice(0, 7)}`);
        return passed;
      } finally {
        runtime.remove(runner);
        rmSync(checkout, { recursive: true, force: true });
      }
    },

    publish(id: string, options: { branch?: boolean } = {}) {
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
      const target = options.branch ? `refs/heads/${record.change}` : 'refs/heads/main';
      const url = git(['-C', mirror, 'config', 'remote.origin.url']);
      git(['-C', mirror, 'push', '--quiet', url, `${verification.candidate}:${target}`]);
      save({ ...record, state: 'published' });
      say(`${id} published ${verification.candidate.slice(0, 7)} to ${target.replace('refs/heads/', '')}`);
    },
  };
};
