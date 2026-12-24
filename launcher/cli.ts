import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { parseArgs } from 'node:util';
import { brokerHost } from './adapters/processes/broker-host.ts';
import { alive } from './adapters/processes/processes.ts';
import { watcherHost } from './adapters/processes/watcher-host.ts';
import { workerTokensFile } from './adapters/files/worker-tokens.ts';
import { hostGit } from './adapters/git/git.ts';
import { runFiles } from './adapters/files/runs.ts';
import { reachFiles } from './adapters/files/reach.ts';
import { scratchFolders } from './adapters/files/scratch.ts';
import { harness, type Identity, type Plugin } from './app/workers/harness.ts';
import { missingIdentityFix } from './app/wording.ts';
import { repoSource } from './domain/change.ts';
import type { Tools } from './domain/run.ts';
import { activities, record } from './adapters/files/activity.ts';
import { dashboard } from './dashboard.ts';
import { doctor, type Probes } from './app/host/doctor.ts';
import { devcontainerCli, environments } from './adapters/docker/environment.ts';
import { image } from './adapters/docker/images.ts';
import { confirm } from './adapters/processes/prompt.ts';
import { gatewayControl } from './app/host/gateway.ts';
import { dockerProblem } from './adapters/docker/docker-probe.ts';
import { confined, docker, network } from './adapters/docker/runtime.ts';
import { lessonInboxes } from './adapters/files/lessons.ts';
import { carried, modelRoles, yaml } from './domain/settings.ts';
import { commands } from './adapters/processes/shell.ts';
import { autoShipList } from './adapters/files/auto-ship.ts';
import { heartbeatSeconds, watcher } from './app/host/watch.ts';
import { autoShipSummary, watchControl } from './app/host/watcher-control.ts';
import { gatewayName } from './domain/addresses.ts';

const { run, read } = commands;

const usage = `usage: harness <command> [arguments] [options]

  start [<repo> | <owner>/<repo>] [--name <change>] [--from <git url>] [--base <rev>] [--detach]
      without a repo, the one whose checkout you are in; without --name, a generated one
  attach <repo>/<change>                      starts a stopped worker and its omp session first
  refresh <repo>/<change>
  list
  settings                                    open the omp settings every worker gets, models included, in $VISUAL or
                                              $EDITOR
  gateway up|down|status                      also starts, stops and reports the watcher
  upgrade                                     pull the harness's own checkout, then bring images, proxy and gateway
                                              up to date
  doctor
  ship <repo>/<change> [--branch <name>]      rebase the worker's commits onto main, check them, and push them to main or
                                              the branch; the worker keeps running
  watch                                       ship workers' requests for the repos in ~/.harness/auto-ship, in the
                                              foreground; gateway up runs it in the background
  allow <repo>/<change> <host>                let that worker, and no other, reach a host over HTTPS until its change ends
  disallow <repo>/<change> <host>            take that host back; a connection already open stays open
  discard <repo>/<change> [--yes]             drop a change: its worker, token and record; asks first if work would be lost
  dashboard [--port <port>]                   a page on 127.0.0.1 showing each change, with its actions

A change is <repo>/<change>, or just <change> when no other repo has one of that name.`;

const parsed = (() => {
  try {
    return parseArgs({
      allowPositionals: true,
      options: {
        from: { type: 'string' },
        base: { type: 'string' },
        detach: { type: 'boolean' },
        yes: { type: 'boolean' },
        branch: { type: 'string' },
        name: { type: 'string' },
        port: { type: 'string' },
        request: { type: 'string' },
        help: { type: 'boolean', short: 'h' },
      },
    });
  } catch (error) {
    console.error(`${error instanceof Error ? error.message.split('.')[0] : error}\n\n${usage}`);
    process.exit(2);
  }
})();
const { positionals, values } = parsed;
if (values.help || positionals[0] === 'help') {
  console.log(usage);
  process.exit(0);
}
const [command, id = '', host = ''] = positionals;

process.env.COPYFILE_DISABLE = '1';
const home = process.env.HARNESS_HOME ?? join(homedir(), '.harness');
const recorded = ['start', 'refresh', 'discard', 'ship', 'allow', 'disallow', 'upgrade'].includes(command ?? '')
  || (command === 'gateway' && id !== 'status');
const activity = recorded ? record(home, process.argv.slice(2)) : undefined;
const say = (line: string) => {
  console.log(line);
  activity?.say(line);
};
const root = join(import.meta.dirname, '..');
const layer = image(root, 'worker');
const proxyImage = image(root, 'proxy');
const environment = environments({
  commands, runtime: docker(commands), layer, defaults: image(root, 'default'), context: root,
  scratch: () => mkdtempSync(join(tmpdir(), 'harness-environment-')),
});
const workerImage = { ref: environment.defaultImage, ensure: environment.ensureDefault };
const wanted: Omit<Tools, 'harness'> = JSON.parse(readFileSync(join(import.meta.dirname, '..', 'tools.json'), 'utf8'));
type FetchedPlugin = Exclude<Plugin, 'harness'>;
const sources: Record<FetchedPlugin, { url: string; paths: string[] }> = {
  ponytail: { url: 'https://github.com/DietrichGebert/ponytail', paths: [] },
  snippets: { url: 'https://github.com/yearofthedan/snippets', paths: ['.claude-plugin', 'plugins'] },
};
const mirror = (plugin: FetchedPlugin) => join(home, 'tools', `${plugin}.git`);
const archive = (plugin: Plugin, ref: string) => {
  const [repository, paths] = plugin === 'harness'
    ? [root, ['.claude-plugin', 'plugin']] : [mirror(plugin), sources[plugin].paths];
  return run('git', ['-C', repository, 'archive', '--format=tar', ref, ...paths]);
};
const npmVersion = (pkg: string, version: string) =>
  version === 'latest' ? read('npm', ['view', `${pkg}@latest`, 'version']) : version;

const commit = (plugin: FetchedPlugin, version: string): string => {
  const path = mirror(plugin);
  if (existsSync(path)) run('git', ['-C', path, 'fetch', '--quiet', '--prune', 'origin']);
  else run('git', ['clone', '--quiet', '--mirror', sources[plugin].url, path]);
  const ref = version === 'latest' ? 'HEAD' : version;
  return read('git', ['-C', path, 'rev-parse', '--verify', `${ref}^{commit}`]);
};

const tools = (): Tools => ({
  omp: npmVersion('@oh-my-pi/pi-coding-agent', wanted.omp),
  bun: npmVersion('bun', wanted.bun),
  ponytail: commit('ponytail', wanted.ponytail),
  snippets: commit('snippets', wanted.snippets),
  harness: read('git', ['-C', root, 'rev-parse', 'HEAD']),
});

const seedSettings = (): string => {
  try {
    const listing = JSON.parse(read('omp', ['config', 'list', '--scope', 'global', '--json'], { quiet: true }));
    return yaml(carried(listing, JSON.parse(readFileSync(join(import.meta.dirname, '..', 'omp-settings.json'), 'utf8'))));
  } catch {
    return '';
  }
};

const settingsFile = () => {
  const file = join(home, 'omp', 'config.yml');
  if (!existsSync(file)) {
    const seed = seedSettings();
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, '# omp settings for every harness worker, yours to edit. The harness overlay\n'
      + '# (image/worker/omp/config.yml in the harness repo) outranks them. A worker reads this file when it\n'
      + '# starts; harness refresh <change> gives a running worker your edits.\n' + seed);
    say(`${file} holds the omp settings every worker gets; ${seed
      ? 'it starts from the worker-safe part of your own omp settings' : 'it starts empty'}`);
  }
  return file;
};

const workerSettings = () => readFileSync(settingsFile(), 'utf8');

const editSettings = () => {
  const file = settingsFile();
  const before = readFileSync(file, 'utf8');
  const editor = process.env.VISUAL || process.env.EDITOR || 'vi';
  run('sh', ['-c', `${editor} "$1"`, 'sh', file], { terminal: true });
  say(readFileSync(file, 'utf8') === before
    ? `${file} is unchanged`
    : `${file} saved. New workers get it when they start; harness refresh <change> gives it to a running one`);
};

const ompAgentDirectory = (): string => {
  try {
    return read('omp', ['config', 'path'], { quiet: true });
  } catch {
    return join(homedir(), '.omp', 'agent');
  }
};

const hostIdentity = (): Identity | undefined => {
  try {
    const setting = (key: string) => read('git', ['config', '--get', key], { quiet: true });
    const identity = { name: setting('user.name'), email: setting('user.email') };
    return identity.name && identity.email ? identity : undefined;
  } catch {
    return undefined;
  }
};

const grants: string[] = JSON.parse(readFileSync(join(root, 'gateway', 'models.json'), 'utf8'));

const reach = reachFiles(home);

const h = harness({
  reach,
  run,
  tools,
  archive,
  runtime: docker(commands),
  git: hostGit(commands, home),
  tokens: workerTokensFile(join(home, 'gateway', 'clients.json')),
  runs: runFiles(home),
  scratch: scratchFolders,
  models: grants,
  settings: workerSettings,
  identity: hostIdentity,
  environment,
  workerImage: workerImage.ref,
  layer: layer.ref.split(':')[1] ?? '',
  proxyImage: proxyImage.ref,
  confirm,
  say,
});

const control = gatewayControl({
  gatewayFolder: join(home, 'gateway'),
  runtime: docker(commands),
  host: brokerHost(commands, home),
  versions: () => ({ omp: npmVersion('@oh-my-pi/pi-coding-agent', wanted.omp), bun: npmVersion('bun', wanted.bun) }),
  hostName: process.env.HARNESS_HOST ?? 'host.lima.internal',
  worker: workerImage,
  proxy: proxyImage,
  reach,
  context: root,
  say,
});

const autoShip = autoShipList(home);

const watches = watchControl(watcherHost(read, join(import.meta.dirname, 'cli.ts'), home), autoShip, say);

const probeScript = `
const reach = async (url) => {
  try { return (await fetch(url, { signal: AbortSignal.timeout(5000) })).status; }
  catch (error) { return String(error.cause?.code ?? error.cause?.message ?? error.message); }
};
console.log(JSON.stringify({
  registry: await reach('https://registry.npmjs.org/'),
  gateway: await reach('http://harness-gateway:4000/healthz'),
  outside: await reach('https://example.com/'),
}));`;

const probes: Probes = {
  node: process.versions.node,
  devcontainerCli,
  identity: () => hostIdentity() ? undefined : missingIdentityFix,
  docker: () => dockerProblem(run),
  oomKilledWorkers: () => h.workers().filter((worker) => worker.oomKilled).map((worker) => worker.id),
  missingImages: () => [workerImage.ref, proxyImage.ref].filter((ref) => {
    try {
      run('docker', ['image', 'inspect', ref], { quiet: true });
      return false;
    } catch {
      return true;
    }
  }),
  omp: () => {
    try {
      return read('omp', ['--version'], { quiet: true }).replace(/^omp\//, '');
    } catch {
      return undefined;
    }
  },
  devcontainer: () => {
    try {
      return read('npx', ['--yes', devcontainerCli, '--version'], { quiet: true });
    } catch {
      return undefined;
    }
  },
  broker: () => control.broker(),
  gateway: () => docker(commands).state(gatewayName),
  clients: () => {
    const path = join(home, 'gateway', 'clients.json');
    try {
      JSON.parse(readFileSync(path, 'utf8'));
      return undefined;
    } catch (error) {
      return `${path} does not parse (${error instanceof Error ? error.message : error}). Run: ./do setup`;
    }
  },
  proxy: () => {
    try {
      docker(commands).ensureProxy(proxyImage.ref, reach.folders());
      return undefined;
    } catch (error) {
      return `harness-proxy did not start: ${error instanceof Error ? error.message : error}`;
    }
  },
  fromWorker: () => JSON.parse(read('docker', ['run', '--rm', '--network', network, ...confined,
    workerImage.ref, 'node', '--input-type=module', '-e', probeScript])),
};

const needsDocker = ['start', 'allow', 'disallow', 'refresh', 'attach', 'list', 'discard', 'ship', 'gateway', 'dashboard', 'upgrade', 'catch-up'];
const problem = needsDocker.includes(command ?? '') ? dockerProblem(run) : undefined;

try {
  if (problem) throw new Error(`${problem}. Then harness doctor checks the rest of the setup.`);
  switch (command) {
    case 'upgrade':
      run('git', ['-C', root, 'pull', '--ff-only'], { terminal: true });
      run(process.execPath, [join(import.meta.dirname, 'cli.ts'), 'catch-up'], { terminal: true });
      break;
    case 'catch-up':
      await control.catchUp();
      for (const line of h.list().filter((entry) => entry.includes('old image'))) console.log(line);
      break;
    case 'start':
      await control.catchUp();
      watches.up(true);
      {
        const started = h.start(repoSource(id || undefined, () => read('git', ['remote', 'get-url', 'origin'], { quiet: true })),
          { from: values.from, base: values.base, name: values.name });
        activity?.done(0);
        if (values.detach) console.log(`harness attach ${started} opens its omp`);
        else {
          console.log(`attaching to ${started}: C-b d detaches, harness attach ${started} comes back`);
          h.attach(started);
        }
      }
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
    case 'settings':
      editSettings();
      break;
    case 'discard':
      h.discard(id, { yes: values.yes });
      break;
    case 'allow':
      docker(commands).ensureImage(proxyImage, root);
      h.allow(id, host);
      break;
    case 'disallow':
      h.disallow(id, host);
      break;
    case 'gateway':
      if (id === 'up') {
        await control.up();
        watches.up();
      } else if (id === 'down') {
        await watches.down();
        await control.down();
      } else if (id === 'status') for (const line of [...await control.status(), watches.status()]) console.log(line);
      else {
        console.error(usage);
        process.exitCode = 2;
      }
      break;
    case 'doctor': {
      const lines = await doctor(probes);
      for (const line of lines) console.log(`${line.ok ? '✓' : '✗'} ${line.text}`);
      if (lines.some((line) => !line.ok)) process.exitCode = 1;
      break;
    }
    case 'ship': {
      const request = values.request === undefined ? undefined : Number(values.request);
      if (request !== undefined && !Number.isInteger(request)) throw new Error(`--request ${values.request} is not a request number`);
      if (!h.ship(id, { branch: values.branch, request })) process.exitCode = 1;
      break;
    }
    case 'watch': {
      if (id !== '') throw new Error('harness watch takes no change: it ships requests from every change of the repos in ~/.harness/auto-ship');
      watches.refuseSecond(process.pid);
      const watching = watcher({
        runs: runFiles(home),
        autoShip,
        ship: (change, n, log) => {
          const out = openSync(log, 'a');
          const child = spawn(process.execPath, [join(import.meta.dirname, 'cli.ts'), 'ship', change, '--request', String(n)],
            { stdio: ['ignore', out, out] });
          closeSync(out);
          return { done: new Promise((resolve) => child.on('exit', (code) => resolve(code ?? 1)).on('error', () => resolve(1))) };
        },
        fetch: (repo) => run('git', ['-C', join(home, 'mirrors', `${repo}.git`), 'fetch', '--quiet', '--prune', 'origin']),
        notify: (message) => {
          if (process.platform === 'darwin') {
            run('osascript', ['-e', `display notification ${JSON.stringify(message)} with title "harness"`], { quiet: true });
          }
        },
        say,
      });
      say(`watcher running in the foreground; it ${autoShipSummary(autoShip)}`);
      const pass = () => {
        try {
          watching.pass();
        } catch (error) {
          say(`watch pass failed: ${error instanceof Error ? error.message : String(error)}`);
        }
      };
      const timer = setInterval(pass, heartbeatSeconds * 1000);
      pass();
      await new Promise((resolve) => process.once('SIGTERM', resolve).once('SIGINT', resolve));
      clearInterval(timer);
      await watching.stop();
      break;
    }
    case 'dashboard': {
      await control.catchUp();
      const port = Number(values.port ?? 7777);
      const agentDirectory = ompAgentDirectory();
      const hosts = readFileSync(join(root, 'image', 'proxy', 'allow'), 'utf8');
      const token = randomBytes(24).toString('base64url');
      const board = dashboard({
        token,
        port,
        workers: () => h.workers(),
        gateway: async () => [...await control.status(), watches.status()],
        peek: (change) => h.peek(change),
        transcript: (change, session) => h.transcript(change, session),
        activities: () => activities(home),
        reach: () => ({ hosts, grants, roles: modelRoles(workerSettings()) }),
        lessons: () => lessonInboxes(home, agentDirectory),
        autoShip: () => autoShip.repos(),
        setAutoShip: (repo, on) => autoShip.set(repo, on),
        requestOutput: (change, n) => h.requestOutput(change, n),
        alive,
        spawn: (argv, output) => {
          const child = spawn(process.execPath, [join(import.meta.dirname, 'cli.ts'), ...argv], { stdio: ['ignore', 'pipe', 'pipe'] });
          child.stdout.on('data', (chunk: Buffer) => output(chunk.toString('utf8')));
          child.stderr.on('data', (chunk: Buffer) => output(chunk.toString('utf8')));
          return child.pid;
        },
      });
      createServer((request, response) => {
        let body = '';
        request.on('data', (chunk: Buffer) => {
          body += chunk.toString('utf8');
        });
        request.on('end', () => {
          board.handle({ method: request.method ?? 'GET', url: request.url ?? '/', headers: request.headers as Record<string, string>, body })
            .then((answer) => response.writeHead(answer.status, answer.headers).end(answer.body))
            .catch((error: unknown) => response.writeHead(500).end(error instanceof Error ? error.message : String(error)));
        });
      }).listen(port, '127.0.0.1', () => console.log(`harness dashboard: http://127.0.0.1:${port}/?token=${token}`));
      break;
    }
    default:
      console.error(usage);
      process.exitCode = 2;
  }
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  console.error(message);
  activity?.say(message);
  process.exitCode = 1;
}
activity?.done(Number(process.exitCode ?? 0));
