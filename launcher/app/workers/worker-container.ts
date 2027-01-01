import { createHash } from 'node:crypto';
import type { ChangeId } from '../../domain/change.ts';
import type { Forward, Tools } from '../../domain/run.ts';
import { missingIdentityFix, oomKilledNote } from '../wording.ts';
import { type Identity, type Plugin, type Setup, step } from './setup.ts';
import { gatewayName, gatewayPort, portOffset } from '../../domain/addresses.ts';
import type { Command, Environment } from '../../ports/environment.ts';

export const agentFiles =
  'cd "$HOME/.omp/agent" 2>/dev/null || exit 0; set -- $(ls -d sessions implement 2>/dev/null); [ $# -eq 0 ] || tar -c "$@"';

export const link = ({ host }: Forward) => `http://127.0.0.1:${host}`;

export const argv = (command: Command) => typeof command === 'string' ? ['sh', '-c', command] : command;

export const shown = (command: Command) => typeof command === 'string' ? command : command.join(' ');

export const pack = (setup: Setup, dir: string) => setup.run('tar', ['-c', '--no-xattrs', '-C', dir, '.']);

export const summary = (tools: Tools) =>
  `omp ${tools.omp}, bun ${tools.bun}, ponytail ${tools.ponytail.slice(0, 7)}, snippets ${tools.snippets.slice(0, 7)}, harness ${tools.harness.slice(0, 7)}`;

export const toolsDir = (tools: Pick<Tools, 'omp' | 'bun'>) => `omp-${tools.omp}-bun-${tools.bun}`;

export const mounts = (setup: Setup, changeId: ChangeId) => [
  `${setup.git.mirrorPath(changeId.repo)}:/mirror:ro`, `${setup.runs.outbox(changeId)}:/harness/out`,
  `${setup.runs.inbox(changeId)}:/harness/in:ro`, `${setup.runs.shared(changeId)}:/harness/shared`];

export const postCreate = (setup: Setup, container: string, environment: Environment) => {
  for (const command of environment.postCreate) {
    step(setup, `postCreateCommand: ${shown(command)}`);
    setup.runtime.stream(container, argv(command));
  }
};

export const listen = (setup: Setup, container: string, ports: Forward[]) => {
  if (ports.length > 0) setup.runtime.exec(container, ['harness-ports', ...ports.map(({ port }) => `${port}:${port + portOffset}`)]);
};

export const forward = (setup: Setup, id: string, container: string, wanted: number[], before: Forward[] = []): Forward[] => {
  const ports = wanted.map((port) => before.find((known) => known.port === port) ?? { port, host: port });
  listen(setup, container, ports);
  const published = setup.runtime.startRelays(id, container, ports, setup.proxyImage);
  for (const forwarded of published) setup.say(`port ${forwarded.port} opens at ${link(forwarded)}`);
  return published;
};

export const modelsFile = (setup: Setup, token: string) => {
  const providers = [...new Set(setup.models.map((grant) => grant.split('/')[0]))];
  return `providers:\n${providers.map((provider) =>
    `  ${provider}:\n    transport: pi-native\n    baseUrl: http://${gatewayName}:${gatewayPort}\n    apiKey: ${token}\n`).join('')}`;
};

export const settingsDigest = (settings: string) => createHash('sha256').update(settings).digest('hex').slice(0, 12);

export const deliver = (setup: Setup, container: string, tools: Tools, session: string): { settings: string } => {
  const { runtime } = setup;
  step(setup, `omp ${tools.omp} and bun ${tools.bun} (installed once per version pair)`);
  runtime.installTools(setup.workerImage.ref, ['harness-tools', tools.bun, tools.omp]);
  const unpack = (plugin: Plugin, ref: string) =>
    runtime.exec(container, ['sh', '-c', `rm -rf "$HOME/${plugin}" && mkdir -p "$HOME/${plugin}" && tar -x -C "$HOME/${plugin}"`],
      setup.archive(plugin, ref));
  unpack('ponytail', tools.ponytail);
  unpack('snippets', tools.snippets);
  unpack('harness', tools.harness);
  const settings = setup.settings();
  runtime.exec(container, ['sh', '-c', 'mkdir -p "$HOME/.omp/agent" && cat > "$HOME/.omp/agent/config.yml"'], settings);
  step(setup, 'Ponytail, snippets and harness plugins, then omp in tmux');
  runtime.stream(container, ['harness-session', session, toolsDir(tools)]);
  return { settings: settingsDigest(settings) };
};

export const requireIdentity = (setup: Setup): Identity => {
  const found = setup.identity();
  if (!found) throw new Error(missingIdentityFix);
  return found;
};

export const commitAs = (setup: Setup, container: string, { name, email }: Identity) => {
  step(setup, `the worker commits as ${name} <${email}>`);
  setup.runtime.exec(container, ['git', '-C', '/work', 'config', 'user.name', name]);
  setup.runtime.exec(container, ['git', '-C', '/work', 'config', 'user.email', email]);
};

export const ompRunning = (setup: Setup, id: string, container: string) => {
  step(setup, 'checking omp stays up');
  const report = setup.runtime.output(container, ['harness-omp-alive']);
  if (report !== '') {
    throw new Error(`omp exited in ${id} right after it started:\n${report}\n`
      + `harness attach ${id} shows its pane; omp's own log is under ~/.omp/logs in the worker; `
      + `harness refresh ${id} starts it again`);
  }
};

export const startIfStopped = (setup: Setup, id: string, container: string): boolean => {
  const { runtime } = setup;
  const state = runtime.state(container);
  if (state === undefined) throw new Error(`the worker container of ${id} is gone; harness discard ${id} drops the change`);
  if (state === 'running') return false;
  if (runtime.list().find((found) => found.change === id)?.oomKilled) setup.say(`${id}: ${oomKilledNote}`);
  step(setup, `starting the stopped worker ${id}`);
  runtime.start(container);
  return true;
};
