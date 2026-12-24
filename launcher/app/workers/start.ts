import { randomInt, randomUUID } from 'node:crypto';
import { freeName, parseChangeId, type RepoSource } from '../../domain/change.ts';
import type { Forward, RunRecord } from '../../domain/run.ts';
import { gatewayName } from '../../domain/addresses.ts';
import { containerOf } from './load.ts';
import { environmentAt, type Setup, step } from './setup.ts';
import {
  commitAs, deliver, forward, modelsFile, mounts, ompRunning, pack, postCreate, requireIdentity, summary,
} from './worker-container.ts';

export type StartOptions = { from?: string; base?: string; name?: string };

export const start = (setup: Setup, source: RepoSource, options: StartOptions = {}): string => {
  const { runtime, git, tokens, runs } = setup;
  const { repo } = source;
  const change = options.name ?? freeName(new Set(runs.changes().map((known) => known.change)), randomInt);
  const id = `${repo}/${change}`;
  const changeId = parseChangeId(id);
  if (runs.exists(changeId)) throw new Error(`${id} already exists`);
  if (runtime.state(gatewayName) !== 'running') throw new Error('the gateway is not running; start it with harness gateway up');
  const author = requireIdentity(setup);
  step(setup, `${git.hasMirror(repo) ? 'fetching' : 'cloning'} the mirror of ${repo}`);
  const mirrorPath = git.fetchMirror(repo, options.from ?? source.from);
  const base = git.commitOf(mirrorPath, options.base ?? 'main');
  step(setup, 'resolving omp, Bun, Ponytail and snippets versions');
  const tools = setup.tools();
  const session = randomUUID();
  const container = containerOf(changeId);
  const environment = environmentAt(setup, mirrorPath, base, repo);
  let ports: Forward[] = [];
  let delivered: { settings?: string } = {};
  setup.scratch.within('start', (checkout) => {
    let admitted = false;
    try {
      git.cloneOnBranch(mirrorPath, checkout, change, base);
      const token = tokens.admit(container, setup.models);
      admitted = true;
      runtime.ensureProxy(setup.proxyImage, setup.reach.folders());
      step(setup, `starting worker ${container} at ${base.slice(0, 7)}`);
      runs.makeRunFolders(changeId);
      runtime.startWorker(container, id, environment.image, mounts(setup, changeId));
      runtime.exec(container, ['tar', '-x', '--warning=no-unknown-keyword', '-C', '/work'], pack(setup, checkout));
      commitAs(setup, container, author);
      runtime.exec(container, ['sh', '-c', 'mkdir -p "$HOME/.omp/agent" && cat > "$HOME/.omp/agent/models.yml"'], modelsFile(setup, token));
      postCreate(setup, container, environment);
      ports = forward(setup, id, container, environment.forwardPorts);
      delivered = deliver(setup, container, tools, session);
    } catch (error) {
      if (admitted) tokens.revoke(container);
      runtime.removeRelays(id);
      runtime.remove(container);
      setup.reach.forget(container);
      runs.remove(changeId);
      throw error;
    }
  });
  const record: RunRecord = {
    repo, change, base, image: runtime.imageId(environment.image), layer: setup.layer, ...delivered, ports, session, tools,
    toolHistory: [tools], state: 'running',
  };
  runs.write(record);
  ompRunning(setup, id, container);
  setup.say(`worker ${id} at ${base.slice(0, 7)}, ${summary(tools)}`);
  return id;
};
