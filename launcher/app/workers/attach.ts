import { load } from './load.ts';
import { type Setup, step } from './setup.ts';
import { listen, ompRunning, startIfStopped, toolsDir } from './worker-container.ts';

export const attach = (setup: Setup, id: string) => {
  const { runtime } = setup;
  const { record, changeId, container } = load(setup, id);
  const named = `${record.repo}/${record.change}`;
  const started = startIfStopped(setup, named, container);
  if (started) listen(setup, container, record.ports ?? []);
  const sessionless = !started && setup.runtime.output(container, ['harness-omp-alive', '0']) !== '';
  if (started || sessionless) {
    step(setup, `restarting omp ${record.tools.omp} on its session`);
    runtime.stream(container, ['harness-session', record.session, toolsDir(record.tools)]);
    ompRunning(setup, id, container);
  }
  try {
    runtime.attach(container);
  } catch (error) {
    const history = runtime.state(container) === undefined ? setup.runs.history(changeId) : undefined;
    if (history === undefined) throw error;
    setup.say(`${named} is done; its worker is retired and its history is in ${history}`);
  }
};
