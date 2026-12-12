import { existsSync, readFileSync } from 'node:fs';
import { connect } from 'node:net';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { harness, type Plugin, type Tools } from './harness.ts';
import { doctor, type Probes } from './doctor.ts';
import { confined, docker, dockerProblem, network } from './runtime.ts';
import { run, text } from './shell.ts';

const usage = `usage: harness <command> [<repo>/<change>] [options]

  start <repo>/<change> [--from <git url>] [--base <rev>] [--detach]
  attach <repo>/<change>
  refresh <repo>/<change>
  list
  doctor
  finish <repo>/<change> [--yes]
  verify <repo>/<change>
  publish <repo>/<change> [--branch]`;

const confirm = (question: string): boolean => {
  process.stdout.write(`${question} [y/N] `);
  const answer = readFileSync(0, 'utf8').split('\n')[0] ?? '';
  return /^y(es)?$/i.test(answer.trim());
};

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    from: { type: 'string' },
    base: { type: 'string' },
    detach: { type: 'boolean' },
    yes: { type: 'boolean' },
    branch: { type: 'boolean' },
  },
});
const [command, id = ''] = positionals;

process.env.COPYFILE_DISABLE = '1';
const home = process.env.HARNESS_HOME ?? join(homedir(), '.harness');
const wanted: Tools = JSON.parse(readFileSync(join(import.meta.dirname, '..', 'tools.json'), 'utf8'));
const sources: Record<Plugin, { url: string; paths: string[] }> = {
  ponytail: { url: 'https://github.com/DietrichGebert/ponytail', paths: [] },
  snippets: { url: 'https://github.com/yearofthedan/snippets', paths: ['.claude-plugin', 'plugins'] },
};
const mirror = (plugin: Plugin) => join(home, 'tools', `${plugin}.git`);
const npmVersion = (pkg: string, version: string) =>
  version === 'latest' ? text(run('npm', ['view', `${pkg}@latest`, 'version'])) : version;

const commit = (plugin: Plugin, version: string): string => {
  const path = mirror(plugin);
  if (existsSync(path)) run('git', ['-C', path, 'fetch', '--quiet', '--prune', 'origin']);
  else run('git', ['clone', '--quiet', '--mirror', sources[plugin].url, path]);
  const ref = version === 'latest' ? 'HEAD' : version;
  return text(run('git', ['-C', path, 'rev-parse', '--verify', `${ref}^{commit}`]));
};

const tools = (): Tools => ({
  omp: npmVersion('@oh-my-pi/pi-coding-agent', wanted.omp),
  bun: npmVersion('bun', wanted.bun),
  ponytail: commit('ponytail', wanted.ponytail),
  devSkills: commit('snippets', wanted.devSkills),
});

const gatewayHost = process.env.HARNESS_GATEWAY_HOST ?? 'host.lima.internal';

const h = harness({
  run,
  tools,
  archive: (plugin, ref) => run('git', ['-C', mirror(plugin), 'archive', '--format=tar', ref, ...sources[plugin].paths]),
  runtime: docker(run),
  home,
  models: JSON.parse(readFileSync(join(import.meta.dirname, '..', 'gateway', 'models.json'), 'utf8')),
  gatewayHost,
  workerImage: 'harness-worker',
  proxyImage: 'harness-proxy',
  confirm,
  say: (line) => console.log(line),
});

const probeScript = `
const reach = async (url) => {
  try { return (await fetch(url, { signal: AbortSignal.timeout(5000) })).status; }
  catch (error) { return String(error.cause?.code ?? error.cause?.message ?? error.message); }
};
console.log(JSON.stringify({
  registry: await reach('https://registry.npmjs.org/'),
  gateway: await reach('http://harness-proxy:4000/'),
  outside: await reach('https://example.com/'),
}));`;

const probes: Probes = {
  node: process.versions.node,
  docker: () => dockerProblem(run),
  missingImages: () => ['harness-worker', 'harness-proxy'].filter((image) => {
    try {
      run('docker', ['image', 'inspect', image], { quiet: true });
      return false;
    } catch {
      return true;
    }
  }),
  omp: () => {
    try {
      return text(run('omp', ['--version'], { quiet: true })).replace(/^omp\//, '');
    } catch {
      return undefined;
    }
  },
  listening: (port) => new Promise((resolve) => {
    const socket = connect({ host: '127.0.0.1', port, timeout: 1000 });
    const done = (open: boolean) => {
      socket.destroy();
      resolve(open);
    };
    socket.on('connect', () => done(true)).on('error', () => done(false)).on('timeout', () => done(false));
  }),
  clients: () => {
    const path = join(home, 'gateway', 'clients.json');
    try {
      JSON.parse(readFileSync(path, 'utf8'));
      return undefined;
    } catch (error) {
      return `${path} does not parse (${error instanceof Error ? error.message : error}). Run: ./do harness-setup`;
    }
  },
  proxy: () => {
    try {
      docker(run).ensureProxy('harness-proxy', gatewayHost);
      return undefined;
    } catch (error) {
      return `harness-proxy did not start: ${error instanceof Error ? error.message : error}`;
    }
  },
  fromWorker: () => JSON.parse(text(run('docker', ['run', '--rm', '--network', network, ...confined,
    'harness-worker', 'node', '--input-type=module', '-e', probeScript]))),
};

const needsDocker = ['start', 'refresh', 'attach', 'list', 'finish', 'verify'];
const problem = needsDocker.includes(command ?? '') ? dockerProblem(run) : undefined;

try {
  if (problem) throw new Error(`${problem}. Then harness doctor checks the rest of the setup.`);
  switch (command) {
    case 'start':
      h.start(id, { from: values.from, base: values.base });
      if (!values.detach) h.attach(id);
      break;
    case 'refresh':
      h.refresh(id);
      break;
    case 'attach':
      h.attach(id);
      break;
    case 'list':
      for (const line of h.list()) console.log(line);
      break;
    case 'finish':
      h.finish(id, { yes: values.yes });
      break;
    case 'verify':
      if (!h.verify(id)) process.exitCode = 1;
      break;
    case 'doctor': {
      const lines = await doctor(probes);
      for (const line of lines) console.log(`${line.ok ? '✓' : '✗'} ${line.text}`);
      if (lines.some((line) => !line.ok)) process.exitCode = 1;
      break;
    }
    case 'publish':
      h.publish(id, { branch: values.branch });
      break;
    default:
      console.error(usage);
      process.exitCode = 2;
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
