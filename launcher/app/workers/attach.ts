import { load } from './load.ts';
import { type Setup, step } from './setup.ts';
import { listen, ompRunning, startIfStopped, toolsDir } from './worker-container.ts';

export const attach = (setup: Setup, id: string) => {
  const { runtime } = setup;
  const { record, container } = load(setup, id);
  if (startIfStopped(setup, `${record.repo}/${record.change}`, container)) {
    listen(setup, container, record.ports ?? []);
    step(setup, `restarting omp ${record.tools.omp} on its session`);
    runtime.stream(container, ['harness-session', record.session, toolsDir(record.tools)]);
    ompRunning(setup, id, container);
  }
  runtime.attach(container);
};
