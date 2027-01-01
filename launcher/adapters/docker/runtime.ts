import { portOffset } from '../../domain/addresses.ts';
import type { Forward } from '../../domain/run.ts';
import type { Image } from '../../ports/images.ts';
import type { Commands, RunOptions } from '../../ports/process.ts';
import type { Container, GatewaySpec, Runtime } from '../../ports/runtime.ts';

export const network = 'harness';
const proxy = 'harness-proxy';
const toolsVolume = 'harness-tools';
const tools = `${toolsVolume}:/opt/tools:ro`;
const caches = ['harness-pnpm-store:/pnpm-store', 'harness-pnpm-cache:/pnpm-cache', 'harness-corepack:/corepack'];
const label = 'harness.change';
const relayLabel = 'harness.relay';
export const confined = ['--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--init'];
const workerMemory = ['--memory', '5g'];
const versionLabel = 'harness.version';

type Screen = { isTTY?: boolean; write(text: string): unknown };

const tmuxModes = { mouseClicks: 1000, mouseDrags: 1002, mouseMotion: 1003, mouseSgr: 1006, focusEvents: 1004, bracketedPaste: 2004 };
const showCursor = '\x1b[?25h';
const tmuxModesOff = Object.values(tmuxModes).map((mode) => `\x1b[?${mode}l`).join('') + showCursor;

const tryDocker = (commands: Commands, args: string[], options: RunOptions = { quiet: true }): boolean => {
  try {
    commands.run('docker', args, options);
    return true;
  } catch {
    return false;
  }
};

const tryDockerOutput = (commands: Commands, args: string[]): string | undefined => {
  try {
    return commands.read('docker', args, { quiet: true });
  } catch {
    return undefined;
  }
};

const exists = (commands: Commands, kind: 'network' | 'container', name: string): boolean => tryDocker(commands, [kind, 'inspect', name]);

const startRelay = (commands: Commands, change: string, worker: string, { port, host }: Forward, image: string): Forward => {
  const inner = port + portOffset;
  const relay = `${worker}-port-${port}`;
  for (let offered = host; offered < host + 20; offered += 1) {
    const started = tryDocker(commands, ['run', '-d', '--name', relay, '--label', `${relayLabel}=${change}`,
      '--restart', 'unless-stopped', ...confined, '-p', `127.0.0.1:${offered}:${inner}`, image,
      'socat', `TCP-LISTEN:${inner},fork,reuseaddr`, `TCP:${worker}:${inner}`]) && tryDocker(commands, ['network', 'connect', network, relay]);
    if (started) return { port, host: offered };
    commands.run('docker', ['rm', '-f', relay], { quiet: true });
  }
  throw new Error(`127.0.0.1 has no free port from ${host} to ${host + 19} for ${change}'s port ${port}`);
};

const runsImage = (commands: Commands, container: string, image: string): boolean =>
  commands.read('docker', ['container', 'inspect', '--format', '{{.Image}}', container])
    === commands.read('docker', ['image', 'inspect', '--format', '{{.Id}}', image]);

const oomKilledContainers = (commands: Commands, containers: string[]): Set<string> => {
  const lines = commands.read('docker', ['container', 'inspect', '--format', '{{.Name}}\t{{.State.OOMKilled}}', ...containers]);
  return new Set(lines.split('\n').map((line) => line.split('\t'))
    .filter(([, killed]) => killed === 'true').map(([name = '']) => name.replace(/^\//, '')));
};

const ensureProxy = (commands: Commands, image: string, reach: { hosts: string; log: string }): 'kept' | 'started' | 'replaced' => {
  if (!exists(commands, 'network', network)) commands.run('docker', ['network', 'create', '--internal', network]);
  const found = exists(commands, 'container', proxy);
  if (found && runsImage(commands, proxy, image)) return 'kept';
  if (found) commands.run('docker', ['rm', '-f', proxy], { quiet: true });
  commands.run('docker', ['run', '-d', '--name', proxy, '--restart', 'unless-stopped', ...confined, '--user', `${process.getuid?.() ?? 1000}:${process.getgid?.() ?? 1000}`,
    '--memory', '256m', '--log-opt', 'max-size=10m', '-v', `${reach.hosts}:/reach:ro`, '-v', `${reach.log}:/log`, image]);
  commands.run('docker', ['network', 'connect', network, proxy]);
  return found ? 'replaced' : 'started';
};

const gatewayRunArgs = ({ name, image, argv, env, secrets, mounts, user, version }: GatewaySpec): string[] => [
  'run', '-d', '--name', name, '--restart', 'unless-stopped', '--user', user, ...confined,
  '--label', `${versionLabel}=${version}`,
  ...Object.entries(env).flatMap(([name, value]) => ['-e', `${name}=${value}`]),
  ...Object.keys(secrets).flatMap((name) => ['-e', name]), ...[tools, ...mounts].flatMap((mount) => ['-v', mount]), image, ...argv,
];

const workerContainers = (commands: Commands): Container[] => {
  const lines = commands.read('docker', ['ps', '-a', '--filter', `label=${label}`, '--format', `{{.Names}}\t{{.Label "${label}"}}\t{{.State}}\t{{.RunningFor}}`]);
  if (lines === '') return [];
  const rows = lines.split('\n').map((line) => line.split('\t'));
  const killed = oomKilledContainers(commands, rows.map(([name = '']) => name));
  return rows.map(([name = '', change = '', state = '', age]) => ({ change, state, age, oomKilled: killed.has(name) }));
};

export const docker = (commands: Commands, screen: Screen = process.stdout): Runtime => ({
  ensureImage(image, context, args = {}) {
    if (this.hasImage(image.ref)) return false;
    commands.run('docker', ['build', '-f', image.containerfile, '-t', image.ref, '-t', image.name,
      ...Object.entries(args).flatMap(([name, value]) => ['--build-arg', `${name}=${value}`]), context], { terminal: true });
    return true;
  },
  hasImage(ref) {
    return tryDocker(commands, ['image', 'inspect', ref]);
  },
  startRelays(change, worker, ports, image) {
    this.removeRelays(change);
    return ports.map((forward) => startRelay(commands, change, worker, forward, image));
  },
  removeRelays(change) {
    const relays = commands.read('docker', ['ps', '-aq', '--filter', `label=${relayLabel}=${change}`]);
    if (relays !== '') commands.run('docker', ['rm', '-f', ...relays.split('\n')], { quiet: true });
  },
  ensureProxy(image, reach) {
    return ensureProxy(commands, image, reach);
  },
  version(container) {
    const value = tryDockerOutput(commands, ['container', 'inspect', '--format', `{{index .Config.Labels "${versionLabel}"}}`, container]);
    return value === '' || value === '<no value>' ? undefined : value;
  },
  startGateway(spec) {
    commands.run('docker', gatewayRunArgs(spec), { env: { ...process.env, ...spec.secrets } });
    commands.run('docker', ['network', 'connect', network, spec.name]);
  },
  state(container) {
    return tryDockerOutput(commands, ['container', 'inspect', '--format', '{{.State.Status}}', container]);
  },
  installTools(image, argv) {
    commands.run('docker', ['run', '--rm', '--network', network, ...confined, '-v', `${toolsVolume}:/opt/tools`, image, ...argv],
      { terminal: true });
  },
  startWorker(container, change, image, mounts) {
    commands.run('docker', ['volume', 'create', container]);
    commands.run('docker', ['run', '-d', '--name', container, '--label', `${label}=${change}`, '--network', network,
      '-v', `${container}:/work`, ...[tools, ...caches, ...mounts].flatMap((mount) => ['-v', mount]), ...confined, ...workerMemory,
      image, 'sleep', 'infinity']);
  },
  startRunner(container, image) {
    commands.run('docker', ['run', '-d', '--name', container, '--network', network,
      ...caches.flatMap((mount) => ['-v', mount]), ...confined, ...workerMemory, image, 'sleep', 'infinity']);
  },
  start(container) {
    commands.run('docker', ['start', container], { quiet: true });
  },
  exec(container, argv, input) {
    return commands.run('docker', ['exec', ...(input === undefined ? [] : ['-i']), container, ...argv], { input });
  },
  output(container, argv) {
    return commands.read('docker', ['exec', container, ...argv]);
  },
  stream(container, argv) {
    commands.run('docker', ['exec', container, ...argv], { terminal: true });
  },
  passes(container, argv) {
    return tryDocker(commands, ['exec', container, ...argv], { terminal: true });
  },
  attach(container) {
    try {
      commands.run('docker', ['exec', '-it', '-e', 'TERM=xterm-256color', container, 'tmux', 'attach', '-t', 'omp'], { terminal: true });
    } finally {
      if (screen.isTTY) screen.write(tmuxModesOff);
    }
  },
  remove(container, options = {}) {
    commands.run('docker', ['rm', '-f', container], { quiet: true });
    if (!options.keepVolume) tryDocker(commands, ['volume', 'rm', container]);
  },
  list() {
    return workerContainers(commands);
  },
  imageId(image) {
    return commands.read('docker', ['image', 'inspect', '--format', '{{.Id}}', image]);
  },
  uid(image, user) {
    return tryDockerOutput(commands, ['run', '--rm', '--network', 'none', '--entrypoint', 'id', image, '-u', user]);
  },
});
