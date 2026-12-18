import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { homedir, tmpdir, userInfo } from 'node:os';
import { dirname, join } from 'node:path';
import { parseArgs } from 'node:util';
import { workerTokensFile } from './adapters/worker-tokens.ts';
import { hostGit } from './adapters/git.ts';
import { runFiles } from './adapters/runs.ts';
import { harness, type Identity, missingIdentityFix, type Plugin } from './app/harness.ts';
import { repoSource } from './domain/change.ts';
import type { Tools } from './domain/run.ts';
import { activities, record } from './activity.ts';
import { dashboard } from './dashboard.ts';
import { doctor, type Probes } from './doctor.ts';
import { devcontainerCli, environments } from './environment.ts';
import { image } from './images.ts';
import { confirm } from './prompt.ts';
import { brokerPort, gatewayControl, type Host } from './gateway.ts';
import { dockerProblem } from './docker-probe.ts';
import { confined, docker, gateway, network } from './runtime.ts';
import { carried, yaml } from './settings.ts';
import { run, text } from './shell.ts';
import { autoShipRepos, setAutoShip, shipping } from './auto-ship.ts';
import { heartbeatSeconds, watchControl, watcher } from './watch.ts';

const usage = `usage: harness <command> [arguments] [options]

  start [<repo> | <owner>/<repo>] [--name <change>] [--from <git url>] [--base <rev>] [--detach]
      without a repo, the one whose checkout you are in; without --name, a generated one
  attach <repo>/<change>                      starts a stopped worker and its omp session first
  refresh <repo>/<change>
  list
  gateway up|down|status                      also starts, stops and reports the watcher
  upgrade                                     pull snippets, then bring images, proxy and gateway up to date
  doctor
  ship <repo>/<change> [--branch <name>]      rebase the worker's commits onto main, check them, and push them to main or
                                              the branch; the worker keeps running
  watch                                       ship workers' requests for the repos in ~/.harness/auto-ship, in the
                                              foreground; gateway up runs it in the background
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
const [command, id = ''] = positionals;

process.env.COPYFILE_DISABLE = '1';
const home = process.env.HARNESS_HOME ?? join(homedir(), '.harness');
const recorded = ['start', 'refresh', 'discard', 'ship', 'upgrade'].includes(command ?? '')
  || (command === 'gateway' && id !== 'status');
const activity = recorded ? record(home, process.argv.slice(2)) : undefined;
const say = (line: string) => {
  console.log(line);
  activity?.say(line);
};
const root = join(import.meta.dirname, '..', '..');
const layer = image(root, 'worker');
const proxyImage = image(root, 'proxy');
const environment = environments({
  run, runtime: docker(run), layer, defaults: image(root, 'default'), context: root,
  scratch: () => mkdtempSync(join(tmpdir(), 'harness-environment-')),
});
const workerImage = { ref: environment.defaultImage, ensure: environment.ensureDefault };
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
  snippets: commit('snippets', wanted.snippets),
});

const seedSettings = (): string => {
  try {
    const listing = JSON.parse(text(run('omp', ['config', 'list', '--scope', 'global', '--json'], { quiet: true })));
    return yaml(carried(listing, JSON.parse(readFileSync(join(import.meta.dirname, '..', 'omp-settings.json'), 'utf8'))));
  } catch {
    return '';
  }
};

const workerSettings = () => {
  const file = join(home, 'omp', 'config.yml');
  if (!existsSync(file)) {
    const seed = seedSettings();
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, '# omp settings for every harness worker, yours to edit. The harness overlay\n'
      + '# (harness/image/worker/omp/config.yml in snippets) outranks them. A worker reads this file when it\n'
      + '# starts; harness refresh <change> gives a running worker your edits.\n' + seed);
    say(`${file} holds the omp settings every worker gets; ${seed
      ? 'it starts from the worker-safe part of your own omp settings' : 'it starts empty'}`);
  }
  return readFileSync(file, 'utf8');
};

const hostIdentity = (): Identity | undefined => {
  try {
    const setting = (key: string) => text(run('git', ['config', '--get', key], { quiet: true }));
    const identity = { name: setting('user.name'), email: setting('user.email') };
    return identity.name && identity.email ? identity : undefined;
  } catch {
    return undefined;
  }
};

const h = harness({
  run,
  tools,
  archive: (plugin, ref) => run('git', ['-C', mirror(plugin), 'archive', '--format=tar', ref, ...sources[plugin].paths]),
  runtime: docker(run),
  git: hostGit(run, home),
  tokens: workerTokensFile(join(home, 'gateway', 'clients.json')),
  runs: runFiles(home),
  models: JSON.parse(readFileSync(join(import.meta.dirname, '..', 'gateway', 'models.json'), 'utf8')),
  settings: workerSettings,
  identity: hostIdentity,
  environment,
  workerImage: workerImage.ref,
  layer: layer.ref.split(':')[1] ?? '',
  proxyImage: proxyImage.ref,
  confirm,
  say,
});

const listening = (port: number) => new Promise<boolean>((resolve) => {
  const socket = connect({ host: '127.0.0.1', port, timeout: 1000 });
  const done = (open: boolean) => {
    socket.destroy();
    resolve(open);
  };
  socket.on('connect', () => done(true)).on('error', () => done(false)).on('timeout', () => done(false));
});

const host: Host = {
  spawnBroker: (log) => {
    run('omp', ['--version'], { quiet: true });
    const out = openSync(log, 'a');
    const child = spawn('omp', ['auth-broker', 'serve'], { detached: true, stdio: ['ignore', out, out] });
    closeSync(out);
    child.unref();
    if (child.pid === undefined) throw new Error('omp auth-broker serve did not start');
    return child.pid;
  },
  isBroker: (pid) => {
    try {
      return text(run('ps', ['-p', String(pid), '-o', 'command='], { quiet: true })).includes('auth-broker');
    } catch {
      return false;
    }
  },
  stopBroker: async (pid) => {
    process.kill(pid, 'SIGTERM');
    const alive = () => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    };
    for (let waited = 0; alive() && waited < 130_000; waited += 250) await new Promise((resolve) => setTimeout(resolve, 250));
    if (alive()) throw new Error(`broker pid ${pid} still running after 130 seconds`);
  },
  listening,
  holder: (port) => {
    try {
      const pid = Number(text(run('lsof', ['-nP', '-t', `-iTCP:${port}`, '-sTCP:LISTEN'], { quiet: true })).split('\n')[0]);
      return pid > 0 ? pid : undefined;
    } catch {
      return undefined;
    }
  },
  brokerHealthy: async () => {
    try {
      return (await fetch(`http://127.0.0.1:${brokerPort}/v1/healthz`, { signal: AbortSignal.timeout(1000) })).ok;
    } catch {
      return false;
    }
  },
  brokerToken: () => text(run('omp', ['auth-broker', 'token'])),
  user: `${userInfo().uid}:${userInfo().gid}`,
};

const control = gatewayControl({
  home,
  runtime: docker(run),
  host,
  versions: () => ({ omp: npmVersion('@oh-my-pi/pi-coding-agent', wanted.omp), bun: npmVersion('bun', wanted.bun) }),
  hostName: process.env.HARNESS_HOST ?? 'host.lima.internal',
  worker: workerImage,
  proxy: proxyImage,
  context: root,
  say,
});

const watches = watchControl(home, {
  spawnWatcher: (log) => {
    const out = openSync(log, 'a');
    const child = spawn(process.execPath, [join(import.meta.dirname, 'cli.ts'), 'watch'], { detached: true, stdio: ['ignore', out, out] });
    closeSync(out);
    child.unref();
    if (child.pid === undefined) throw new Error('harness watch did not start');
    return child.pid;
  },
  isWatcher: (pid) => {
    try {
      return text(run('ps', ['-p', String(pid), '-o', 'command='], { quiet: true })).includes('cli.ts watch');
    } catch {
      return false;
    }
  },
  stop: async (pid) => {
    process.kill(pid, 'SIGTERM');
    const alive = () => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    };
    while (alive()) await new Promise((resolve) => setTimeout(resolve, 1000));
  },
}, say);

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
      return text(run('omp', ['--version'], { quiet: true })).replace(/^omp\//, '');
    } catch {
      return undefined;
    }
  },
  devcontainer: () => {
    try {
      return text(run('npx', ['--yes', devcontainerCli, '--version'], { quiet: true }));
    } catch {
      return undefined;
    }
  },
  broker: () => control.broker(),
  gateway: () => docker(run).state(gateway),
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
      docker(run).ensureProxy(proxyImage.ref);
      return undefined;
    } catch (error) {
      return `harness-proxy did not start: ${error instanceof Error ? error.message : error}`;
    }
  },
  fromWorker: () => JSON.parse(text(run('docker', ['run', '--rm', '--network', network, ...confined,
    workerImage.ref, 'node', '--input-type=module', '-e', probeScript]))),
};

const needsDocker = ['start', 'refresh', 'attach', 'list', 'discard', 'ship', 'gateway', 'dashboard', 'upgrade', 'catch-up'];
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
        const started = h.start(repoSource(id || undefined, () => text(run('git', ['remote', 'get-url', 'origin'], { quiet: true }))),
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
    case 'discard':
      h.discard(id, { yes: values.yes });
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
      const watching = watcher({
        home,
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
      say(`watcher running in the foreground; it ${shipping(home)}`);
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
      const token = randomBytes(24).toString('base64url');
      const board = dashboard({
        token,
        port,
        workers: () => h.workers(),
        gateway: async () => [...await control.status(), watches.status()],
        sessions: (change) => h.sessions(change),
        transcript: (change, session) => h.transcript(change, session),
        activities: () => activities(home),
        autoShip: () => autoShipRepos(home),
        setAutoShip: (repo, on) => setAutoShip(home, repo, on),
        requestOutput: (change, n) => h.requestOutput(change, n),
        alive: (pid) => {
          try {
            process.kill(pid, 0);
            return true;
          } catch {
            return false;
          }
        },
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
