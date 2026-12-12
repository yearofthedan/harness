export type Line = { ok: boolean; text: string };

export type Reach = number | string;

export type Probes = {
  node: string;
  docker(): string | undefined;
  missingImages(): string[];
  omp(): string | undefined;
  listening(port: number): Promise<boolean>;
  clients(): string | undefined;
  proxy(): string | undefined;
  fromWorker(): { registry: Reach; gateway: Reach; outside: Reach };
};

export const brokerPort = 8765;
export const gatewayPort = 4000;

const ok = (text: string): Line => ({ ok: true, text });
const fail = (text: string): Line => ({ ok: false, text });

export const doctor = async (probe: Probes): Promise<Line[]> => {
  const lines: Line[] = [];
  const major = Number(probe.node.split('.')[0]);
  lines.push(major >= 26 ? ok(`node ${probe.node}`) : fail(`node ${probe.node}; the launcher needs Node 26 or later`));

  const omp = probe.omp();
  lines.push(omp ? ok(`omp ${omp} on the host`) : fail('omp is not on the host PATH; the broker and gateway run from it'));
  lines.push(await probe.listening(brokerPort)
    ? ok(`auth broker answering on 127.0.0.1:${brokerPort}`)
    : fail(`auth broker not answering on 127.0.0.1:${brokerPort}. Run: omp auth-broker serve`));
  lines.push(await probe.listening(gatewayPort)
    ? ok(`gateway answering on 127.0.0.1:${gatewayPort}`)
    : fail(`gateway not answering on 127.0.0.1:${gatewayPort}. Run: OMP_AUTH_BROKER_URL=http://127.0.0.1:${brokerPort} `
      + `omp auth-gateway serve --bind 127.0.0.1:${gatewayPort} --clients ~/.harness/gateway/clients.json`));
  const clients = probe.clients();
  lines.push(clients ? fail(clients) : ok('gateway client list parses'));

  const docker = probe.docker();
  if (docker) return [...lines, fail(docker)];
  lines.push(ok('docker CLI reaches a container runtime'));
  const missing = probe.missingImages();
  if (missing.length > 0) return [...lines, fail(`images not built: ${missing.join(', ')}. Run: ./do harness-setup`)];
  lines.push(ok('images harness-worker and harness-proxy built'));
  const proxy = probe.proxy();
  if (proxy) return [...lines, fail(proxy)];
  lines.push(ok('harness-proxy running on the harness network'));

  const reach = probe.fromWorker();
  lines.push(typeof reach.registry === 'number' && reach.registry < 500
    ? ok('from a worker: registry.npmjs.org through the proxy')
    : fail(`from a worker: registry.npmjs.org unreachable through the proxy (${reach.registry}). `
      + 'A worker image built before the harness changed misses its proxy settings: ./do harness-setup'));
  lines.push(typeof reach.gateway === 'number'
    ? ok(`from a worker: gateway through harness-proxy:${gatewayPort}`)
    : fail(`from a worker: gateway unreachable through harness-proxy:${gatewayPort} (${reach.gateway}). `
      + 'Check the gateway binds where the proxy looks (HARNESS_GATEWAY_HOST)'));
  lines.push(typeof reach.outside === 'number'
    ? fail(`from a worker: example.com answered ${reach.outside}; the proxy allowlist is not holding`)
    : ok('from a worker: example.com blocked'));
  return lines;
};
