import { type Run, text } from './shell.ts';

export const network = 'harness';
export const proxy = 'harness-proxy';
const label = 'harness.change';

export type Container = { change: string; state: string };

export type Runtime = {
  ensureProxy(image: string, gatewayHost: string): void;
  startWorker(container: string, change: string, image: string, env: Record<string, string>): void;
  startRunner(container: string, image: string): void;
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

const confined = ['--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--init'];

export const docker = (run: Run): Runtime => ({
  ensureProxy(image, gatewayHost) {
    if (!exists(run, 'network', network)) run('docker', ['network', 'create', '--internal', network]);
    if (exists(run, 'container', proxy)) return;
    run('docker', ['run', '-d', '--name', proxy, '--restart', 'unless-stopped', '-e', `GATEWAY_HOST=${gatewayHost}`, image]);
    run('docker', ['network', 'connect', network, proxy]);
  },
  startWorker(container, change, image, env) {
    const vars = Object.entries(env).flatMap(([key, value]) => ['-e', `${key}=${value}`]);
    run('docker', ['volume', 'create', container]);
    run('docker', ['run', '-d', '--name', container, '--label', `${label}=${change}`, '--network', network,
      '-v', `${container}:/work`, ...confined, ...vars, image, 'sleep', 'infinity']);
  },
  startRunner(container, image) {
    run('docker', ['run', '-d', '--name', container, '--network', network, ...confined,
      '-e', `HTTP_PROXY=http://${proxy}:8888`, '-e', `HTTPS_PROXY=http://${proxy}:8888`, image, 'sleep', 'infinity']);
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
    const lines = text(run('docker', ['ps', '-a', '--filter', `label=${label}`, '--format', `{{.Label "${label}"}}\t{{.State}}`]));
    return lines === '' ? [] : lines.split('\n').map((line) => {
      const [change = '', state = ''] = line.split('\t');
      return { change, state };
    });
  },
  imageId(image) {
    return text(run('docker', ['image', 'inspect', '--format', '{{.Id}}', image]));
  },
});
