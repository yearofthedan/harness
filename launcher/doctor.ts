import type { BrokerState } from './ports/broker.ts';
import { devcontainerCli } from './adapters/docker/environment.ts';
import { oomKilledNote } from './app/harness.ts';
import { brokerPort, gatewayPort } from './domain/addresses.ts';

type Line = { ok: boolean; text: string };

type Reach = number | string;

type WorkerReach = { registry: Reach; gateway: Reach; outside: Reach };

export type Probes = {
  node: string;
  identity(): string | undefined;
  docker(): string | undefined;
  missingImages(): string[];
  oomKilledWorkers(): string[];
  omp(): string | undefined;
  devcontainer(): string | undefined;
  broker(): Promise<BrokerState>;
  gateway(): string | undefined;
  clients(): string | undefined;
  proxy(): string | undefined;
  fromWorker(): WorkerReach;
};

const ok = (text: string): Line => ({ ok: true, text });
const fail = (text: string): Line => ({ ok: false, text });

const brokerLine = (broker: BrokerState): Line => {
  if (broker.state === 'harness') return ok(`auth broker running on 127.0.0.1:${brokerPort}, pid ${broker.pid}`);
  if (broker.state === 'other') {
    return fail(`127.0.0.1:${brokerPort} is held by ${broker.pid ? `pid ${broker.pid}` : 'a process'} `
      + 'that harness did not start. Stop it, then run: harness gateway up');
  }
  return fail(`auth broker not running on 127.0.0.1:${brokerPort}. Run: harness gateway up`);
};

const hostLines = async (probe: Probes): Promise<Line[]> => {
  const major = Number(probe.node.split('.')[0]);
  const omp = probe.omp();
  const devcontainer = probe.devcontainer();
  const broker = await probe.broker();
  const identity = probe.identity();
  const clients = probe.clients();
  return [
    major >= 26 ? ok(`node ${probe.node}`) : fail(`node ${probe.node}; the launcher needs Node 26 or later`),
    omp ? ok(`omp ${omp} on the host`) : fail('omp is not on the host PATH; the broker and gateway run from it'),
    devcontainer ? ok(`devcontainer CLI ${devcontainer}, which builds each repo's environment`)
      : fail(`npx could not run ${devcontainerCli}, which builds each repo's environment; check that npx is on the PATH and this Mac reaches registry.npmjs.org`),
    brokerLine(broker),
    identity ? fail(identity) : ok('git on this machine has a user.name and user.email for workers to commit as'),
    clients ? fail(clients) : ok('gateway client list parses'),
  ];
};

const containerLines = (probe: Probes): { lines: Line[]; gatewayUp: boolean } => {
  const docker = probe.docker();
  if (docker) return { lines: [fail(docker)], gatewayUp: false };
  const lines = [ok('docker CLI reaches a container runtime')];
  const killed = probe.oomKilledWorkers();
  if (killed.length > 0) lines.push(fail(`${killed.join(', ')}: ${oomKilledNote}`));
  const missing = probe.missingImages();
  if (missing.length > 0) {
    return { lines: [...lines, fail(`images not built: ${missing.join(', ')}. Run: harness gateway up`)], gatewayUp: false };
  }
  lines.push(ok('harness-worker and harness-proxy images built for this checkout'));
  const proxy = probe.proxy();
  if (proxy) return { lines: [...lines, fail(proxy)], gatewayUp: false };
  lines.push(ok('harness-proxy running on the harness network'));
  const gateway = probe.gateway();
  if (gateway !== 'running') {
    return { lines: [...lines, fail(`gateway container ${gateway ?? 'not started'}. Run: harness gateway up`)], gatewayUp: false };
  }
  return { lines: [...lines, ok('harness-gateway running on the harness network')], gatewayUp: true };
};

const reachLines = (reach: WorkerReach): Line[] => [
  typeof reach.registry === 'number' && reach.registry < 500
    ? ok('from a worker: registry.npmjs.org through the proxy')
    : fail(`from a worker: registry.npmjs.org unreachable through the proxy (${reach.registry}). `
      + 'A worker image built before the harness changed misses its proxy settings: harness gateway up'),
  typeof reach.gateway === 'number'
    ? ok(`from a worker: gateway at harness-gateway:${gatewayPort}`)
    : fail(`from a worker: gateway unreachable at harness-gateway:${gatewayPort} (${reach.gateway}). `
      + 'A worker image built before the gateway moved into a container sends it to the proxy: harness gateway up'),
  typeof reach.outside === 'number'
    ? fail(`from a worker: example.com answered ${reach.outside}; the proxy allowlist is not holding`)
    : ok('from a worker: example.com blocked'),
];

export const doctor = async (probe: Probes): Promise<Line[]> => {
  const host = await hostLines(probe);
  const { lines, gatewayUp } = containerLines(probe);
  return [...host, ...lines, ...gatewayUp ? reachLines(probe.fromWorker()) : []];
};
