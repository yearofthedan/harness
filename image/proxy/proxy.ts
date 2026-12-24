// The workers' only way out: tunnels HTTPS to the hosts every worker may reach, listed in `allow`, and to those allowed for the
// worker that asks, listed in /reach/<container>. A refusal is a line of JSON on stdout, which the dashboard reads.
import { reverse } from 'node:dns/promises';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { connect, type Socket } from 'node:net';
import { join } from 'node:path';

type ProxySetup = {
  allowed: string[];
  hostsOf: (worker: string) => string[];
  workerAt: (address: string) => Promise<string | undefined>;
  open: (host: string) => Socket;
  log: (line: string) => void;
  now?: () => number;
};

const idleMs = 600_000;
const relogMs = 60_000;
const hostPattern = /^(?=.{1,253}$)[a-z0-9-]+(\.[a-z0-9-]+)+$/;

const target = (url = '') => {
  const [, host = '', port] = /^([^:]+):(\d+)$/.exec(url) ?? [];
  const name = host.toLowerCase().replace(/\.$/, '');
  return port === '443' && hostPattern.test(name) ? name : undefined;
};

export const proxy = ({ allowed, hostsOf, workerAt, open, log, now = Date.now }: ProxySetup) => {
  const logged = new Map<string, number>();

  const refuse = (worker: string | undefined, host: string) => {
    if (worker === undefined) return;
    const key = `${worker} ${host}`;
    if (now() - (logged.get(key) ?? -Infinity) < relogMs) return;
    if (logged.size > 1000) logged.clear();
    logged.set(key, now());
    log(JSON.stringify({ at: now(), worker, host }));
  };

  const mayReach = async (address: string, host: string) => {
    if (allowed.includes(host)) return true;
    const worker = await workerAt(address);
    if (worker !== undefined && hostsOf(worker).includes(host)) return true;
    refuse(worker, host);
    return false;
  };

  const tunnel = (client: Socket, host: string, head: Buffer) => {
    const server = open(host);
    const drop = () => {
      client.destroy();
      server.destroy();
    };
    server.once('connect', () => {
      client.write('HTTP/1.1 200 Connection established\r\n\r\n');
      server.write(head);
      client.pipe(server).pipe(client);
    });
    for (const socket of [client, server]) socket.setTimeout(idleMs, drop).on('error', drop).on('close', drop);
  };

  const server = createServer((_request, response) => response.writeHead(403).end('harness: only HTTPS goes through this proxy\n'));
  server.on('connect', (request, client: Socket, head: Buffer) => {
    client.on('error', () => client.destroy());
    const host = target(request.url);
    const verdict = host === undefined ? Promise.resolve(false) : mayReach(client.remoteAddress?.replace(/^::ffff:/, '') ?? '', host);
    verdict.catch(() => false).then((may) => {
      if (client.destroyed) return;
      if (may && host !== undefined) tunnel(client, host, head);
      else client.end('HTTP/1.1 403 Host not allowed for this harness worker\r\n\r\n');
    });
  });
  return server;
};

export const lines = (file: string): string[] => {
  try {
    return readFileSync(file, 'utf8').split('\n').map((line) => line.trim()).filter((line) => line !== '' && !line.startsWith('#'));
  } catch {
    return [];
  }
};

// Docker names a container's address `<container>.<network>`.
const containerAt = async (address: string) => {
  const names = await reverse(address).catch(() => []);
  return names.find((name) => name.endsWith('.harness'))?.slice(0, -'.harness'.length);
};

if (import.meta.main) {
  proxy({
    allowed: lines(join(import.meta.dirname, 'allow')),
    hostsOf: (worker) => lines(join('/reach', worker)),
    workerAt: containerAt,
    open: (host) => connect(443, host),
    log: console.log,
  }).listen(8888);
}
