import { type BrokerState, brokerPort, gatewayPort } from './gateway.ts';

export type Line = { ok: boolean; text: string };

export type Reach = number | string;

export type Probes = {
  node: string;
  docker(): string | undefined;
  memory(): number;
  missingImages(): string[];
  omp(): string | undefined;
  broker(): Promise<BrokerState>;
  gateway(): string | undefined;
  clients(): string | undefined;
  proxy(): string | undefined;
  fromWorker(): { registry: Reach; gateway: Reach; outside: Reach };
};

const GIB = 2 ** 30;
const MIN_RUNTIME_MEMORY = 4 * GIB;

const ok = (text: string): Line => ({ ok: true, text });
const fail = (text: string): Line => ({ ok: false, text });

export const doctor = async (probe: Probes): Promise<Line[]> => {
  const lines: Line[] = [];
  const major = Number(probe.node.split('.')[0]);
  lines.push(major >= 26 ? ok(`node ${probe.node}`) : fail(`node ${probe.node}; the launcher needs Node 26 or later`));

  const omp = probe.omp();
  lines.push(omp ? ok(`omp ${omp} on the host`) : fail('omp is not on the host PATH; the broker and gateway run from it'));
  const broker = await probe.broker();
  lines.push(broker.state === 'harness' ? ok(`auth broker running on 127.0.0.1:${brokerPort}, pid ${broker.pid}`)
    : broker.state === 'other' ? fail(`127.0.0.1:${brokerPort} is held by ${broker.pid ? `pid ${broker.pid}` : 'a process'} `
      + 'that harness did not start. Stop it, then run: harness gateway up')
    : fail(`auth broker not running on 127.0.0.1:${brokerPort}. Run: harness gateway up`));
  const clients = probe.clients();
  lines.push(clients ? fail(clients) : ok('gateway client list parses'));

  const docker = probe.docker();
  if (docker) return [...lines, fail(docker)];
  lines.push(ok('docker CLI reaches a container runtime'));
  const memory = probe.memory();
  const gib = (memory / GIB).toFixed(1);
  lines.push(memory >= MIN_RUNTIME_MEMORY ? ok(`container runtime has ${gib} GiB of memory`)
    : fail(`container runtime has ${gib} GiB of memory; workers need at least ${MIN_RUNTIME_MEMORY / GIB} GiB. `
      + 'With Colima: colima stop && colima start --runtime docker --memory 6'));
  const missing = probe.missingImages();
  if (missing.length > 0) return [...lines, fail(`images not built: ${missing.join(', ')}. Run: harness gateway up`)];
  lines.push(ok('harness-worker and harness-proxy images built for this checkout'));
  const proxy = probe.proxy();
  if (proxy) return [...lines, fail(proxy)];
  lines.push(ok('harness-proxy running on the harness network'));
  const gateway = probe.gateway();
  if (gateway !== 'running') return [...lines, fail(`gateway container ${gateway ?? 'not started'}. Run: harness gateway up`)];
  lines.push(ok('harness-gateway running on the harness network'));

  const reach = probe.fromWorker();
  lines.push(typeof reach.registry === 'number' && reach.registry < 500
    ? ok('from a worker: registry.npmjs.org through the proxy')
    : fail(`from a worker: registry.npmjs.org unreachable through the proxy (${reach.registry}). `
      + 'A worker image built before the harness changed misses its proxy settings: harness gateway up'));
  lines.push(typeof reach.gateway === 'number'
    ? ok(`from a worker: gateway at harness-gateway:${gatewayPort}`)
    : fail(`from a worker: gateway unreachable at harness-gateway:${gatewayPort} (${reach.gateway}). `
      + 'A worker image built before the gateway moved into a container sends it to the proxy: harness gateway up'));
  lines.push(typeof reach.outside === 'number'
    ? fail(`from a worker: example.com answered ${reach.outside}; the proxy allowlist is not holding`)
    : ok('from a worker: example.com blocked'));
  return lines;
};
