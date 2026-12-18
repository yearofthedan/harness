import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { stepPrefix } from './app/harness.ts';
import type { Image } from './images.ts';
import { gateway as container, type GatewaySpec, type Runtime, toolsVolume, versionLabel } from './runtime.ts';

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

type GatewaySetup = {
  home: string;
  runtime: Runtime;
  host: Host;
  versions: () => { omp: string; bun: string };
  hostName: string;
  worker: { ref: string; ensure(): boolean };
  proxy: Image;
  context: string;
  say: (line: string) => void;
  wait?: (ms: number) => Promise<void>;
};

export type BrokerState = { state: 'harness'; pid: number } | { state: 'other'; pid?: number } | { state: 'none' };

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const gatewayHealthz =
  `fetch('http://127.0.0.1:${gatewayPort}/healthz').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))`;

const withoutProxy = ['env', '-u', 'HTTP_PROXY', '-u', 'HTTPS_PROXY', '-u', 'NO_PROXY', '-u', 'NODE_USE_ENV_PROXY'];

const pollMs = 500;
const brokerTries = 30;
const gatewayTries = 60;

type Poll = (check: () => Promise<boolean> | boolean, tries: number) => Promise<boolean>;

const pollUntil = async (wait: (ms: number) => Promise<void>, check: () => Promise<boolean> | boolean, tries: number) => {
  for (let attempt = 0; attempt < tries; attempt += 1) {
    if (await check()) return true;
    await wait(pollMs);
  }
  return false;
};

const brokerState = async (host: Host, pidFile: string): Promise<BrokerState> => {
  const recorded = existsSync(pidFile) ? Number(readFileSync(pidFile, 'utf8').trim()) : undefined;
  if (recorded && host.isBroker(recorded)) return { state: 'harness', pid: recorded };
  if (await host.listening(brokerPort)) return { state: 'other', pid: host.holder(brokerPort) };
  return { state: 'none' };
};

const gatewayHealthy = (runtime: Runtime): boolean => {
  try {
    runtime.exec(container, [...withoutProxy, 'node', '-e', gatewayHealthz]);
    return true;
  } catch {
    return false;
  }
};

const heldBy = (pid?: number, then = ', then run harness gateway up') =>
  `127.0.0.1:${brokerPort} is held by ${pid ? `pid ${pid}` : 'a process'} that harness did not start, `
  + `likely a broker started by hand. Stop it${pid ? ` (kill ${pid})` : ''}${then}`;

const brokerStatusLine = (found: BrokerState, log: string): string => {
  if (found.state === 'harness') return `broker running, pid ${found.pid}, log ${log}`;
  return found.state === 'other' ? heldBy(found.pid) : 'broker not running';
};

type GatewayChange = { action: 'keep' } | { action: 'start' } | { action: 'replace'; reason: string };

const gatewayChange = ({ state, current, startMissing }: { state?: string; current: boolean; startMissing: boolean }): GatewayChange => {
  if (state === undefined) return startMissing ? { action: 'start' } : { action: 'keep' };
  if (state !== 'running') return { action: 'replace', reason: `replacing ${container}, which was ${state}` };
  return current ? { action: 'keep' } : { action: 'replace', reason: `replacing ${container}: it ran an older image or omp` };
};

const gatewaySpec = (
  { worker, host, hostName, home }: GatewaySetup, { version, omp, bun }: { version: string; omp: string; bun: string },
): GatewaySpec => ({
  image: worker.ref,
  user: host.user,
  version,
  env: { HOME: '/tmp', OMP_AUTH_BROKER_URL: `http://${hostName}:${brokerPort}` },
  secrets: { OMP_AUTH_BROKER_TOKEN: host.brokerToken() },
  mounts: [`${toolsVolume}:/opt/tools:ro`, `${join(home, 'gateway')}:/gateway:ro`],
  argv: [...withoutProxy, `PATH=/opt/tools/omp-${omp}-bun-${bun}/bin:/usr/local/bin:/usr/bin:/bin`,
    'omp', 'auth-gateway', 'serve', '--bind', `0.0.0.0:${gatewayPort}`, '--clients', '/gateway/clients.json'],
});

const ensureImagesAndProxy = ({ worker, proxy, context, say }: GatewaySetup, runtime: Runtime) => {
  if (worker.ensure()) say(`built ${worker.ref}`);
  if (runtime.ensureImage(proxy, context)) say(`built ${proxy.ref}`);
  if (runtime.ensureProxy(proxy.ref) === 'replaced') say('harness-proxy replaced: it ran an older image');
};

type BrokerPaths = { pidFile: string; log: string };

const brokerControl = ({ home, host, say }: GatewaySetup, { pidFile, log }: BrokerPaths, until: Poll) => {
  const state = () => brokerState(host, pidFile);

  const start = async () => {
    const found = await state();
    if (found.state === 'harness') return say(`broker already running, pid ${found.pid}`);
    if (found.state === 'other') throw new Error(heldBy(found.pid));
    mkdirSync(home, { recursive: true });
    const pid = host.spawnBroker(log);
    writeFileSync(pidFile, `${pid}\n`);
    if (!await until(() => host.brokerHealthy(), brokerTries)) {
      throw new Error(`the broker did not answer on 127.0.0.1:${brokerPort} within ${brokerTries * pollMs / 1000} seconds; its log is ${log}`);
    }
    say(`broker running, pid ${pid}, log ${log}`);
  };

  const stop = async () => {
    const found = await state();
    if (found.state === 'harness') {
      say(`stopping broker pid ${found.pid}; it first saves any OAuth refresh in flight`);
      await host.stopBroker(found.pid);
      say('broker stopped');
    } else {
      say(found.state === 'other' ? heldBy(found.pid, '') : 'broker was not running');
    }
    rmSync(pidFile, { force: true });
  };

  return { state, start, stop };
};

const gatewayContainer = (setup: GatewaySetup, until: Poll) => {
  const { runtime, say } = setup;
  const healthy = () => gatewayHealthy(runtime);

  const catchUp = async (startMissing: boolean) => {
    say(`${stepPrefix}checking images, proxy and gateway are current`);
    ensureImagesAndProxy(setup, runtime);
    const { omp, bun } = setup.versions();
    const version = `${runtime.imageId(setup.worker.ref)}+omp-${omp}-bun-${bun}`;
    const change = gatewayChange({
      state: runtime.state(container), current: runtime.label(container, versionLabel) === version, startMissing,
    });
    if (change.action === 'keep') return false;
    if (change.action === 'replace') say(change.reason);
    runtime.remove(container);
    runtime.installTools(setup.worker.ref, ['harness-tools', bun, omp]);
    runtime.startGateway(gatewaySpec(setup, { version, omp, bun }));
    if (!await until(healthy, gatewayTries)) {
      throw new Error(`the gateway did not answer within ${gatewayTries * pollMs / 1000} seconds; docker logs ${container} shows why`);
    }
    say(`gateway running as ${container} on the harness network, omp ${omp}`);
    return true;
  };

  const remove = () => {
    if (runtime.state(container) === undefined) return say('gateway was not running');
    runtime.remove(container);
    say(`gateway ${container} removed`);
  };

  const statusLine = () => {
    const state = runtime.state(container);
    return state ? `gateway ${container} ${state}` : 'gateway not running';
  };

  return { healthy, catchUp, remove, statusLine };
};

export const gatewayControl = (setup: GatewaySetup) => {
  const wait = setup.wait ?? sleep;
  const until: Poll = (check, tries) => pollUntil(wait, check, tries);
  const paths = { pidFile: join(setup.home, 'broker.pid'), log: join(setup.home, 'broker.log') };
  const broker = brokerControl(setup, paths, until);
  const gateway = gatewayContainer(setup, until);

  return {
    broker: broker.state,
    gatewayHealthy: gateway.healthy,

    async up() {
      await broker.start();
      if (!await gateway.catchUp(true)) setup.say(`gateway already running as ${container}`);
    },

    async catchUp() {
      await gateway.catchUp(false);
    },

    async down() {
      gateway.remove();
      await broker.stop();
    },

    async status(): Promise<string[]> {
      return [brokerStatusLine(await broker.state(), paths.log), gateway.statusLine()];
    },
  };
};
