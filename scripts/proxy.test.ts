import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { type AddressInfo, connect, createServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { lines, proxy } from '../image/proxy/proxy.ts';

const servers: { close(): unknown }[] = [];
after(() => servers.forEach((server) => server.close()));

const listen = async (server: Server | ReturnType<typeof proxy>) => {
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return (server.address() as AddressInfo).port;
};

const machine = async (worker: string | undefined, granted: Record<string, string[]> = {}) => {
  const echo = await listen(createServer((socket) => socket.on('error', () => {}).pipe(socket)));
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
    log: (line) => logged.push(line),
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
  return { opened, logged, clock, ask, tunnel: (target: string) => ask(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\nping`) };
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

  it('logs a refusal with its worker, once a minute for a host asked again and again', async () => {
    const { tunnel, logged, clock } = await machine('a');
    for (const wait of [0, 1_000, 60_000]) {
      clock.now += wait;
      await tunnel('api.example.com:443');
    }
    assert.deepEqual(logged.map((line) => JSON.parse(line)),
      [{ at: 1_000_000, worker: 'a', host: 'api.example.com' }, { at: 1_061_000, worker: 'a', host: 'api.example.com' }]);
  });

  it('reads one host a line, and none from a file that is not there', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'harness-proxy-')), 'allow');
    writeFileSync(file, '# npm\nregistry.npmjs.org\n\n');
    assert.deepEqual(lines(file), ['registry.npmjs.org']);
    assert.deepEqual(lines(`${file}-none`), []);
  });
});
