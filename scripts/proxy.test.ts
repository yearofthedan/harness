import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { type AddressInfo, connect, createServer, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { append, isPublic, lines, proxy } from '../image/proxy/proxy.ts';

const servers: { close(): unknown }[] = [];
after(() => servers.forEach((server) => server.close()));

const listen = async (server: Server | ReturnType<typeof proxy>) => {
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return (server.address() as AddressInfo).port;
};

const machine = async (worker: string | undefined, granted: Record<string, string[]> = {}, upstream?: number) => {
  const echo = upstream ?? await listen(createServer((socket) => socket.on('error', () => {}).pipe(socket)));
  const opened: string[] = [];
  const logged: string[] = [];
  const clock = { now: 1_000_000 };
  const port = await listen(proxy({
    allowed: ['registry.npmjs.org'],
    hostsOf: (name) => granted[name] ?? [],
    workerAt: async () => worker,
    open: (host) => {
      opened.push(host);
      return connect(echo, '127.0.0.1');
    },
    log: (name, kind, line) => logged.push(`${name} ${kind} ${JSON.parse(line).host} ${JSON.parse(line).at}`),
    now: () => clock.now,
  }));
  const ask = (text: string) => new Promise<string>((resolve, reject) => {
    const socket = connect(port, '127.0.0.1', () => socket.write(text));
    let answer = '';
    socket.on('data', (chunk) => {
      answer += chunk;
      if (answer.endsWith('ping')) socket.destroy();
    }).on('close', () => resolve(answer)).on('error', reject);
  });
  return { port, opened, logged, clock, ask, tunnel: (target: string) => ask(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\nping`) };
};

describe('proxy', () => {
  it('tunnels any worker to a host every worker may reach', async () => {
    const { tunnel, opened, logged } = await machine(undefined);
    assert.match(await tunnel('Registry.npmjs.org:443'), /^HTTP\/1\.1 200 .*ping$/s);
    assert.deepEqual([opened, logged], [['registry.npmjs.org'], []]);
  });

  it('tunnels a worker to its own hosts, and refuses them to another', async () => {
    const granted = { 'harness-warp-a': ['api.example.com'] };
    assert.match(await (await machine('harness-warp-a', granted)).tunnel('api.example.com:443'), /ping$/);
    for (const worker of ['harness-warp-b', undefined]) {
      const { tunnel, opened } = await machine(worker, granted);
      assert.match(await tunnel('api.example.com:443'), /^HTTP\/1\.1 403 /);
      assert.deepEqual(opened, []);
    }
  });

  it('heeds a host allowed or withdrawn while it runs', async () => {
    const granted: Record<string, string[]> = {};
    const { tunnel } = await machine('a', granted);
    assert.match(await tunnel('api.example.com:443'), / 403 /);
    granted.a = ['api.example.com'];
    assert.match(await tunnel('api.example.com:443'), / 200 /);
    granted.a = [];
    assert.match(await tunnel('api.example.com:443'), / 403 /);
  });

  it('refuses other ports, addresses, hosts that only resemble an allowed one, and plain HTTP', async () => {
    const { tunnel, ask, opened } = await machine('a', { a: ['api.example.com'] });
    for (const target of ['api.example.com:22', '10.0.0.1:443', '[::1]:443', 'api.example.com.evil.com:443', 'x.api.example.com:443', 'localhost:443']) {
      assert.match(await tunnel(target), /^HTTP\/1\.1 403 /, target);
    }
    assert.match(await ask('GET http://registry.npmjs.org/ HTTP/1.1\r\nHost: registry.npmjs.org\r\nConnection: close\r\n\r\n'), / 403 /);
    assert.deepEqual(opened, []);
  });

  it('logs the hosts a worker opened and was refused, once a minute for a host asked again and again', async () => {
    const { tunnel, logged, clock } = await machine('a');
    for (const wait of [0, 1_000, 60_000]) {
      clock.now += wait;
      await tunnel('api.example.com:443');
    }
    await tunnel('registry.npmjs.org:443');
    assert.deepEqual(logged, ['a refused api.example.com 1000000', 'a refused api.example.com 1061000', 'a opened registry.npmjs.org 1061000']);
  });

  it('holds at most 128 connections for one address, and takes new ones as they close', async () => {
    const { port, tunnel } = await machine('a');
    const sockets = await Promise.all(Array.from({ length: 128 }, () => new Promise<Socket>((resolve) => {
      const socket = connect(port, '127.0.0.1', () => resolve(socket)).on('error', () => {});
    })));
    assert.equal(await tunnel('registry.npmjs.org:443').catch(() => ''), '');
    await Promise.all(sockets.map((socket) => new Promise((resolve) => socket.on('close', resolve).destroy())));
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.match(await tunnel('registry.npmjs.org:443'), / 200 /);
  });

  it('adds nothing of its own to a tunnel the host closes', async () => {
    const closing = await listen(createServer((socket) => socket.on('error', () => {}).once('data', () => socket.write('bye', () => socket.resetAndDestroy()))));
    const answer = await (await machine('a', {}, closing)).tunnel('registry.npmjs.org:443');
    assert.doesNotMatch(answer, /502/);
    assert.match(answer, /^HTTP\/1\.1 200 /);
  });

  it('answers that a host it cannot reach is not reachable', async () => {
    const server = createServer();
    const closed = await listen(server);
    await new Promise((resolve) => server.close(resolve));
    assert.match(await (await machine('a', {}, closed)).tunnel('registry.npmjs.org:443'), /^HTTP\/1\.1 502 /);
  });

  it('dials public addresses only', () => {
    for (const address of ['10.1.2.3', '127.0.0.1', '169.254.169.254', '172.17.0.1', '192.168.5.2', '100.100.1.1', '0.0.0.0', '255.255.255.255']) {
      assert.equal(isPublic(address, 4), false, address);
    }
    for (const address of ['::1', '::', 'fd00::1', 'fe80::1', '::ffff:192.168.5.2', '::ffff:7f00:1', '64:ff9b::a00:1']) assert.equal(isPublic(address, 6), false, address);
    for (const [address, family] of [['104.16.1.34', 4], ['172.32.0.1', 4], ['2606:4700::6810:122', 6]] as const) assert.equal(isPublic(address, family), true, address);
  });

  it('starts a new log file when one is full, keeping the one before', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'harness-proxy-')), 'a.refused.jsonl');
    for (const line of ['one', 'two', 'three', 'four', 'five']) append(file, line, 8);
    assert.deepEqual([readFileSync(`${file}.1`, 'utf8'), readFileSync(file, 'utf8')], ['three\nfour\n', 'five\n']);
    assert.equal(existsSync(`${file}.2`), false);
  });

  it('reads one host a line, and none from a file that is not there', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'harness-proxy-')), 'allow');
    writeFileSync(file, '# npm\nregistry.npmjs.org\n\n');
    assert.deepEqual(lines(file), ['registry.npmjs.org']);
    assert.deepEqual(lines(`${file}-none`), []);
  });
});
