import { type Run, text } from './shell.ts';

export const network = 'harness';
export const proxy = 'harness-proxy';
export const gateway = 'harness-gateway';
export const pnpmStore = 'harness-pnpm-store:/pnpm-store';
export const toolsVolume = 'harness-tools';
const label = 'harness.change';

export type Container = { change: string; state: string; age?: string };

export type GatewaySpec = { image: string; argv: string[]; env: Record<string, string>; mounts: string[]; user: string };

export type Runtime = {
  ensureProxy(image: string): void;
  startGateway(spec: GatewaySpec): void;
  state(container: string): string | undefined;
  installTools(image: string, argv: string[]): void;
  startWorker(container: string, change: string, image: string, mounts: string[]): void;
  startRunner(container: string, image: string, mounts: string[]): void;
  exec(container: string, argv: string[], input?: Buffer | string): Buffer;
  passes(container: string, argv: string[]): boolean;
  attach(container: string): void;
  remove(container: string): void;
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

export const confined = ['--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--init'];

export const docker = (run: Run): Runtime => ({
  ensureProxy(image) {
    if (!exists(run, 'network', network)) run('docker', ['network', 'create', '--internal', network]);
    if (exists(run, 'container', proxy)) {
      const running = text(run('docker', ['container', 'inspect', '--format', '{{.Image}}', proxy]));
      if (running === text(run('docker', ['image', 'inspect', '--format', '{{.Id}}', image]))) return;
      run('docker', ['rm', '-f', proxy], { quiet: true });
    }
    run('docker', ['run', '-d', '--name', proxy, '--restart', 'unless-stopped', image]);
    run('docker', ['network', 'connect', network, proxy]);
  },
  startGateway({ image, argv, env, mounts, user }) {
    run('docker', ['run', '-d', '--name', gateway, '--restart', 'unless-stopped', '--user', user, ...confined,
      ...Object.keys(env).flatMap((name) => ['-e', name]), ...mounts.flatMap((mount) => ['-v', mount]), image, ...argv],
    { env: { ...process.env, ...env } });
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
    run('docker', ['run', '--rm', '--network', network, ...confined, '-v', `${toolsVolume}:/opt/tools`, image, ...argv]);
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
  exec(container, argv, input) {
    return run('docker', ['exec', ...(input === undefined ? [] : ['-i']), container, ...argv], { input });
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
  remove(container) {
    run('docker', ['rm', '-f', container], { quiet: true });
    try {
      run('docker', ['volume', 'rm', container], { quiet: true });
    } catch {
      return;
    }
  },
  list() {
    const lines = text(run('docker', ['ps', '-a', '--filter', `label=${label}`, '--format', `{{.Label "${label}"}}\t{{.State}}\t{{.RunningFor}}`]));
    return lines === '' ? [] : lines.split('\n').map((line) => {
      const [change = '', state = '', age] = line.split('\t');
      return { change, state, age };
    });
  },
  imageId(image) {
    return text(run('docker', ['image', 'inspect', '--format', '{{.Id}}', image]));
  },
});
