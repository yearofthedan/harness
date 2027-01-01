import { load } from './load.ts';
import { environmentAt, type Setup, step } from './setup.ts';
import {
  commitAs, deliver, forward, mounts, ompRunning, postCreate, requireIdentity, startIfStopped, summary,
} from './worker-container.ts';

export const refresh = (setup: Setup, id: string) => {
  const { runtime, git, runs } = setup;
  const { record, save, changeId, container } = load(setup, id);
  const name = `${record.repo}/${record.change}`;
  const author = requireIdentity(setup);
  if (setup.workerImage.ensure()) setup.say(`built ${setup.workerImage.ref}`);
  startIfStopped(setup, name, container);
  commitAs(setup, container, author);
  step(setup, `fetching the mirror of ${record.repo}`);
  const mirrorPath = git.fetchMirror(record.repo);
  const environment = environmentAt(setup, mirrorPath, 'main', record.repo);
  const image = runtime.imageId(environment.image);
  if (image !== record.image || !runs.hasRunFolders(changeId)) {
    const omp = runtime.exec(container, ['sh', '-c', 'tar -c -C "$HOME" .omp']);
    runs.makeRunFolders(changeId);
    runtime.remove(container, { keepVolume: true });
    runtime.startWorker(container, name, environment.image, mounts(setup, changeId));
    runtime.exec(container, ['sh', '-c', 'tar -x -C "$HOME"'], omp);
    setup.say(`${id} moved to a new container on the current worker image; its checkout and omp sessions came along`);
  }
  postCreate(setup, container, environment);
  const ports = forward(setup, name, container, environment.forwardPorts, record.ports);
  step(setup, 'resolving omp, Bun, Ponytail and snippets versions');
  const tools = setup.tools();
  const delivered = deliver(setup, container, tools, record.session);
  save({ ...record, image, layer: setup.layer, ...delivered, ports, tools, toolHistory: [...record.toolHistory, tools] });
  ompRunning(setup, id, container);
  setup.say(`${id} now runs ${summary(tools)}`);
};
