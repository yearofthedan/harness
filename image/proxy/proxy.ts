// The workers' only way out: tunnels HTTPS to the hosts every worker may reach, listed in `allow`, and to those allowed for the
// worker that asks, listed in /reach/<container>. /log/<container>.opened.jsonl records the allowed hosts a worker asked for, and
// /log/<container>.refused.jsonl those it was refused, which the dashboard reads.
import { lookup } from 'node:dns';
import { reverse } from 'node:dns/promises';
import { appendFileSync, readFileSync, renameSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { BlockList, connect, type LookupFunction, type Socket } from 'node:net';
import { join } from 'node:path';

type ProxySetup = {
  allowed: string[];
  hostsOf: (worker: string) => string[];
  workerAt: (address: string) => Promise<string | undefined>;
  open: (host: string) => Socket;
  log: (worker: string, kind: 'opened' | 'refused', line: string) => void;
  now?: () => number;
};

const idleMs = 600_000;
const openMs = 15_000;
const connectionsEach = 128;
const logBytes = 1_000_000;
const relogMs = 60_000;
const hostPattern = /^(?=.{1,253}$)[a-z0-9-]+(\.[a-z0-9-]+)+$/;

const target = (url = '') => {
  const [, host = '', port] = /^([^:]+):(\d+)$/.exec(url) ?? [];
  const name = host.toLowerCase().replace(/\.$/, '');
  return port === '443' && hostPattern.test(name) ? name : undefined;
};

export const proxy = ({ allowed, hostsOf, workerAt, open, log, now = Date.now }: ProxySetup) => {
  const logged = new Map<string, number>();

  const record = (worker: string | undefined, kind: 'opened' | 'refused', host: string) => {
    if (worker === undefined) return;
    const key = `${worker} ${kind} ${host}`;
    if (now() - (logged.get(key) ?? -Infinity) < relogMs) return;
    if (logged.size > 1000) logged.clear();
    logged.set(key, now());
    log(worker, kind, JSON.stringify({ at: now(), host }));
  };

  const mayReach = async (address: string, host: string) => {
    const worker = await workerAt(address);
    const may = allowed.includes(host) || (worker !== undefined && hostsOf(worker).includes(host));
    record(worker, may ? 'opened' : 'refused', host);
    return may;
  };

  const tunnel = (client: Socket, host: string, head: Buffer) => {
    const server = open(host);
    let established = false;
    const drop = () => {
      if (established) client.destroy();
      else if (!client.writableEnded) client.end('HTTP/1.1 502 Host not reachable from the harness proxy\r\n\r\n');
      server.destroy();
    };
    const slow = setTimeout(drop, openMs);
    server.once('close', () => clearTimeout(slow));
    server.once('connect', () => {
      clearTimeout(slow);
      established = true;
      client.write('HTTP/1.1 200 Connection established\r\n\r\n');
      server.write(head);
      client.pipe(server).pipe(client);
    });
    for (const socket of [client, server]) socket.setTimeout(idleMs, drop).on('error', drop).on('close', drop);
  };

  const server = createServer((_request, response) => response.writeHead(403).end('harness: only HTTPS goes through this proxy\n'));
  const held = new Map<string, number>();
  server.on('connection', (client: Socket) => {
    const address = client.remoteAddress ?? '';
    const count = held.get(address) ?? 0;
    if (count >= connectionsEach) {
      client.destroy();
      return;
    }
    held.set(address, count + 1);
    client.once('close', () => {
      const left = (held.get(address) ?? 1) - 1;
      if (left > 0) held.set(address, left);
      else held.delete(address);
    });
  });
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

// Two lists, because Node checks an IPv4 address against the IPv6 rules too, where ::ffff:0:0/96 covers them all.
const [own4, own6] = [new BlockList(), new BlockList()];
for (const [address, prefix] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.168.0.0', 16], ['224.0.0.0', 3]] as const) own4.addSubnet(address, prefix, 'ipv4');
for (const [address, prefix] of [['::', 127], ['::ffff:0:0', 96], ['64:ff9b::', 96], ['fc00::', 7], ['fe80::', 10],
  ['ff00::', 8]] as const) own6.addSubnet(address, prefix, 'ipv6');

// Whoever owns an allowed name can point it at the harness's host or a machine beside it, so only public addresses are dialled.
export const isPublic = (address: string, family: number) => !(family === 6 ? own6.check(address, 'ipv6') : own4.check(address, 'ipv4'));

const publicLookup: LookupFunction = (host, options, callback) => {
  lookup(host, { ...options, all: true }, (error, found) => {
    const [first, ...rest] = (found ?? []).filter(({ address, family }) => isPublic(address, family));
    if (error || first === undefined) callback(error ?? new Error(`${host} has no public address`), '', 0);
    else if (options.all) callback(null, [first, ...rest]);
    else callback(null, first.address, first.family);
  });
};

// Appends to a file that moves to <file>.1 once full, so a worker's log takes at most twice `most`.
export const append = (file: string, line: string, most = logBytes) => {
  try {
    if ((statSync(file, { throwIfNoEntry: false })?.size ?? 0) >= most) renameSync(file, `${file}.1`);
    appendFileSync(file, `${line}\n`);
  } catch (error) {
    console.error(`${file}: ${error instanceof Error ? error.message : error}`);
  }
};

// Docker names a container's address `<container>.<network>`.
const containerAt = async (address: string) => {
  const names = await reverse(address).catch(() => []);
  return names.find((name) => /^harness-.+\.harness$/.test(name))?.slice(0, -'.harness'.length);
};

if (import.meta.main) {
  proxy({
    allowed: lines(join(import.meta.dirname, 'allow')),
    hostsOf: (worker) => lines(join('/reach', worker)),
    workerAt: containerAt,
    open: (host) => connect({ port: 443, host, lookup: publicLookup }),
    log: (worker, kind, line) => append(join('/log', `${worker}.${kind}.jsonl`), line),
  }).listen(8888);
}
