import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gateway as container, type Runtime, toolsVolume } from './runtime.ts';

export const brokerPort = 8765;
export const gatewayPort = 4000;

export type Host = {
  spawnBroker(log: string): number;
  isBroker(pid: number): boolean;
  stopBroker(pid: number): Promise<void>;
  listening(port: number): Promise<boolean>;
  holder(port: number): number | undefined;
  brokerHealthy(): Promise<boolean>;
  brokerToken(): string;
  user: string;
};

export type GatewaySetup = {
  home: string;
  runtime: Runtime;
  host: Host;
  versions: () => { omp: string; bun: string };
  hostName: string;
  workerImage: string;
  proxyImage: string;
  say: (line: string) => void;
  wait?: (ms: number) => Promise<void>;
};

export type BrokerState = { state: 'harness'; pid: number } | { state: 'other'; pid?: number } | { state: 'none' };

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export const gatewayHealthz =
  `fetch('http://127.0.0.1:${gatewayPort}/healthz').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))`;

const withoutProxy = ['env', '-u', 'HTTP_PROXY', '-u', 'HTTPS_PROXY', '-u', 'NO_PROXY', '-u', 'NODE_USE_ENV_PROXY'];

export const gatewayControl = (setup: GatewaySetup) => {
  const { home, runtime, host, say } = setup;
  const wait = setup.wait ?? sleep;
  const pidFile = join(home, 'broker.pid');
  const log = join(home, 'broker.log');

  const until = async (check: () => Promise<boolean> | boolean, tries: number): Promise<boolean> => {
    for (let attempt = 0; attempt < tries; attempt += 1) {
      if (await check()) return true;
      await wait(500);
    }
    return false;
  };

  const broker = async (): Promise<BrokerState> => {
    const recorded = existsSync(pidFile) ? Number(readFileSync(pidFile, 'utf8').trim()) : undefined;
    if (recorded && host.isBroker(recorded)) return { state: 'harness', pid: recorded };
    if (await host.listening(brokerPort)) return { state: 'other', pid: host.holder(brokerPort) };
    return { state: 'none' };
  };

  const heldBy = (pid?: number) =>
    `127.0.0.1:${brokerPort} is held by ${pid ? `pid ${pid}` : 'a process'} that harness did not start, `
    + `likely a broker started by hand. Stop it${pid ? ` (kill ${pid})` : ''}, then run harness gateway up`;

  const gatewayHealthy = () => {
    try {
      runtime.exec(container, [...withoutProxy, 'node', '-e', gatewayHealthz]);
      return true;
    } catch {
      return false;
    }
  };

  const startBroker = async () => {
    const found = await broker();
    if (found.state === 'harness') return say(`broker already running, pid ${found.pid}`);
    if (found.state === 'other') throw new Error(heldBy(found.pid));
    mkdirSync(home, { recursive: true });
    const pid = host.spawnBroker(log);
    writeFileSync(pidFile, `${pid}\n`);
    if (!await until(() => host.brokerHealthy(), 30)) {
      throw new Error(`the broker did not answer on 127.0.0.1:${brokerPort} within 15 seconds; its log is ${log}`);
    }
    say(`broker running, pid ${pid}, log ${log}`);
  };

  const startGateway = async () => {
    if (runtime.state(container) === 'running') return say(`gateway already running as ${container}`);
    runtime.remove(container);
    runtime.ensureProxy(setup.proxyImage);
    const { omp, bun } = setup.versions();
    runtime.installTools(setup.workerImage, ['harness-tools', bun, omp]);
    runtime.startGateway({
      image: setup.workerImage,
      user: host.user,
      env: {
        HOME: '/tmp',
        OMP_AUTH_BROKER_URL: `http://${setup.hostName}:${brokerPort}`,
        OMP_AUTH_BROKER_TOKEN: host.brokerToken(),
      },
      mounts: [`${toolsVolume}:/opt/tools:ro`, `${join(home, 'gateway')}:/gateway:ro`],
      argv: [...withoutProxy, `PATH=/opt/tools/omp-${omp}-bun-${bun}/bin:/usr/local/bin:/usr/bin:/bin`,
        'omp', 'auth-gateway', 'serve', '--bind', `0.0.0.0:${gatewayPort}`, '--clients', '/gateway/clients.json'],
    });
    if (!await until(gatewayHealthy, 60)) {
      throw new Error(`the gateway did not answer within 30 seconds; docker logs ${container} shows why`);
    }
    say(`gateway running as ${container} on the harness network, omp ${omp}`);
  };

  return {
    broker,
    gatewayHealthy,

    async up() {
      await startBroker();
      await startGateway();
    },

    async down() {
      if (runtime.state(container) !== undefined) {
        runtime.remove(container);
        say(`gateway ${container} removed`);
      } else {
        say('gateway was not running');
      }
      const found = await broker();
      if (found.state === 'harness') {
        say(`stopping broker pid ${found.pid}; it first saves any OAuth refresh in flight`);
        await host.stopBroker(found.pid);
        say('broker stopped');
      } else if (found.state === 'other') {
        say(heldBy(found.pid).replace(', then run harness gateway up', ''));
      } else {
        say('broker was not running');
      }
      rmSync(pidFile, { force: true });
    },

    async status(): Promise<string[]> {
      const found = await broker();
      const brokerLine = found.state === 'harness' ? `broker running, pid ${found.pid}, log ${log}`
        : found.state === 'other' ? heldBy(found.pid)
        : 'broker not running';
      const state = runtime.state(container);
      return [brokerLine, state ? `gateway ${container} ${state}` : 'gateway not running'];
    },
  };
};
