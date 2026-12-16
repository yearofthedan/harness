import type { Image } from './images.ts';
import { type Run, text } from './shell.ts';

export const network = 'harness';
export const proxy = 'harness-proxy';
export const gateway = 'harness-gateway';
export const pnpmStore = 'harness-pnpm-store:/pnpm-store';
export const corepackCache = 'harness-corepack:/corepack';
export const pnpmCache = 'harness-pnpm-cache:/pnpm-cache';
export const toolsVolume = 'harness-tools';
const label = 'harness.change';

export type Container = { change: string; state: string; age?: string; oomKilled: boolean };

export type GatewaySpec = {
  image: string; argv: string[]; env: Record<string, string>; secrets: Record<string, string>; mounts: string[]; user: string;
  version: string;
};
export const versionLabel = 'harness.version';

export type Runtime = {
  ensureImage(image: Image, context: string): boolean;
  ensureProxy(image: string): 'kept' | 'started' | 'replaced';
  label(container: string, key: string): string | undefined;
  startGateway(spec: GatewaySpec): void;
  state(container: string): string | undefined;
  installTools(image: string, argv: string[]): void;
  startWorker(container: string, change: string, image: string, mounts: string[]): void;
  startRunner(container: string, image: string, mounts: string[]): void;
  start(container: string): void;
  exec(container: string, argv: string[], input?: Buffer | string): Buffer;
  stream(container: string, argv: string[]): void;
  passes(container: string, argv: string[]): boolean;
  attach(container: string): void;
  remove(container: string, options?: { keepVolume?: boolean }): void;
  list(): Container[];
  imageId(image: string): string;
};

const exists = (run: Run, kind: 'network' | 'container', name: string): boolean => {
  try {
    run('docker', [kind, 'inspect', name], { quiet: true });
    return true;
  } catch {
    return false;
  }
};

export const dockerMissing =
  'harness needs the docker CLI. With Colima on a Mac: brew install docker, then colima start --runtime docker';
export const dockerStopped = 'docker reaches no container runtime. Start one: colima start --runtime docker';

export const dockerProblem = (run: Run): string | undefined => {
  try {
    run('docker', ['info'], { quiet: true });
    return undefined;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? dockerMissing : dockerStopped;
  }
};

const oomKilledContainers = (run: Run, containers: string[]): Set<string> => {
  const lines = text(run('docker', ['container', 'inspect', '--format', '{{.Name}}\t{{.State.OOMKilled}}', ...containers]));
  return new Set(lines.split('\n').map((line) => line.split('\t'))
    .filter(([, killed]) => killed === 'true').map(([name = '']) => name.replace(/^\//, '')));
};

export const confined = ['--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--init'];

export const docker = (run: Run): Runtime => ({
  ensureImage(image, context) {
    try {
      run('docker', ['image', 'inspect', image.ref], { quiet: true });
      return false;
    } catch {
      run('docker', ['build', '-f', image.containerfile, '-t', image.ref, '-t', image.name, context], { terminal: true });
      return true;
    }
  },
  ensureProxy(image) {
    if (!exists(run, 'network', network)) run('docker', ['network', 'create', '--internal', network]);
    let outcome: 'started' | 'replaced' = 'started';
    if (exists(run, 'container', proxy)) {
      const running = text(run('docker', ['container', 'inspect', '--format', '{{.Image}}', proxy]));
      if (running === text(run('docker', ['image', 'inspect', '--format', '{{.Id}}', image]))) return 'kept';
      run('docker', ['rm', '-f', proxy], { quiet: true });
      outcome = 'replaced';
    }
    run('docker', ['run', '-d', '--name', proxy, '--restart', 'unless-stopped', image]);
    run('docker', ['network', 'connect', network, proxy]);
    return outcome;
  },
  label(container, key) {
    try {
      const value = text(run('docker', ['container', 'inspect', '--format', `{{index .Config.Labels "${key}"}}`, container], { quiet: true }));
      return value === '' || value === '<no value>' ? undefined : value;
    } catch {
      return undefined;
    }
  },
  startGateway({ image, argv, env, secrets, mounts, user, version }) {
    run('docker', ['run', '-d', '--name', gateway, '--restart', 'unless-stopped', '--user', user, ...confined,
      '--label', `${versionLabel}=${version}`,
      ...Object.entries(env).flatMap(([name, value]) => ['-e', `${name}=${value}`]),
      ...Object.keys(secrets).flatMap((name) => ['-e', name]), ...mounts.flatMap((mount) => ['-v', mount]), image, ...argv],
    { env: { ...process.env, ...secrets } });
    run('docker', ['network', 'connect', network, gateway]);
  },
  state(container) {
    try {
      return text(run('docker', ['container', 'inspect', '--format', '{{.State.Status}}', container], { quiet: true }));
    } catch {
      return undefined;
    }
  },
  installTools(image, argv) {
    run('docker', ['run', '--rm', '--network', network, ...confined, '-v', `${toolsVolume}:/opt/tools`, image, ...argv],
      { terminal: true });
  },
  startWorker(container, change, image, mounts) {
    run('docker', ['volume', 'create', container]);
    run('docker', ['run', '-d', '--name', container, '--label', `${label}=${change}`, '--network', network,
      '-v', `${container}:/work`, ...mounts.flatMap((mount) => ['-v', mount]), ...confined, image, 'sleep', 'infinity']);
  },
  startRunner(container, image, mounts) {
    run('docker', ['run', '-d', '--name', container, '--network', network,
      ...mounts.flatMap((mount) => ['-v', mount]), ...confined, image, 'sleep', 'infinity']);
  },
  start(container) {
    run('docker', ['start', container], { quiet: true });
  },
  exec(container, argv, input) {
    return run('docker', ['exec', ...(input === undefined ? [] : ['-i']), container, ...argv], { input });
  },
  stream(container, argv) {
    run('docker', ['exec', container, ...argv], { terminal: true });
  },
  passes(container, argv) {
    try {
      run('docker', ['exec', container, ...argv], { terminal: true });
      return true;
    } catch {
      return false;
    }
  },
  attach(container) {
    run('docker', ['exec', '-it', '-e', 'TERM=xterm-256color', container, 'tmux', 'attach', '-t', 'omp'], { terminal: true });
  },
  remove(container, options = {}) {
    run('docker', ['rm', '-f', container], { quiet: true });
    if (options.keepVolume) return;
    try {
      run('docker', ['volume', 'rm', container], { quiet: true });
    } catch {
      return;
    }
  },
  list() {
    const lines = text(run('docker', ['ps', '-a', '--filter', `label=${label}`, '--format', `{{.Names}}\t{{.Label "${label}"}}\t{{.State}}\t{{.RunningFor}}`]));
    if (lines === '') return [];
    const rows = lines.split('\n').map((line) => line.split('\t'));
    const killed = oomKilledContainers(run, rows.map(([name = '']) => name));
    return rows.map(([name = '', change = '', state = '', age]) => ({ change, state, age, oomKilled: killed.has(name) }));
  },
  imageId(image) {
    return text(run('docker', ['image', 'inspect', '--format', '{{.Id}}', image]));
  },
});
