import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { gatewayControl } from './gateway.ts';
import type { GatewaySpec, Runtime } from '../../ports/runtime.ts';
import type { BrokerHost } from '../../ports/broker.ts';

const machine = (options: { heldBy?: number; brokerAnswers?: boolean; gatewayAnswers?: boolean; proxy?: 'kept' | 'replaced' } = {}) => {
  let recordedPid: number | undefined;
  const said: string[] = [];
  const brokers = new Set<number>();
  const stopped: number[] = [];
  const started: GatewaySpec[] = [];
  const installs: string[][] = [];
  const containers = new Map<string, string>();
  const labels = new Map<string, string>();
  const built: string[] = [];
  const images = new Set(['harness-proxy:p1']);
  const versions = { omp: '19.6.1', bun: '1.4.5' };
  let nextPid = 500;
  const host: BrokerHost = {
    spawnBroker: () => {
      nextPid += 1;
      brokers.add(nextPid);
      return nextPid;
    },
    log: '/home/.harness/broker.log',
    pid: {
      recorded: () => recordedPid,
      record: (pid) => {
        recordedPid = pid;
      },
      forget: () => {
        recordedPid = undefined;
      },
    },
    isBroker: (pid) => brokers.has(pid),
    stopBroker: async (pid) => {
      brokers.delete(pid);
      stopped.push(pid);
    },
    listening: async () => brokers.size > 0 || options.heldBy !== undefined,
    holder: () => options.heldBy,
    brokerHealthy: async () => options.brokerAnswers ?? true,
    brokerToken: () => 'broker-token',
    user: '501:20',
  };
  const runtime = {
    ensureImage(image: { ref: string }) {
      if (images.has(image.ref)) return false;
      images.add(image.ref);
      built.push(image.ref);
      return true;
    },
    ensureProxy: () => options.proxy ?? 'kept',
    version: (container: string) => labels.get(container),
    imageId: (ref: string) => `id-of-${ref}`,
    uid: () => '1000',
    installTools: (_image: string, argv: string[]) => installs.push(argv),
    startGateway(spec: GatewaySpec) {
      started.push(spec);
      containers.set('harness-gateway', 'running');
      labels.set('harness-gateway', spec.version);
    },
    state: (container: string) => containers.get(container),
    exec() {
      if (options.gatewayAnswers === false) throw new Error('no answer');
      return Buffer.alloc(0);
    },
    remove: (container: string) => containers.delete(container),
  } as unknown as Runtime;
  const control = gatewayControl({
    gatewayFolder: '/home/.harness/gateway', runtime, host, hostName: 'host.lima.internal', context: '/harness',
    worker: { ref: 'harness-worker:w1', ensure: () => runtime.ensureImage({ name: 'harness-worker', ref: 'harness-worker:w1', dir: 'w', containerfile: 'w' }, '/harness') },
    reach: { folders: () => ({ hosts: '/reach/hosts', log: '/reach/log' }), refusals: () => '', hosts: () => [], allow() {}, disallow() {}, forget() {} },
    proxy: { name: 'harness-proxy', ref: 'harness-proxy:p1', dir: 'p', containerfile: 'p' },
    versions: () => ({ ...versions }),
    say: (line) => said.push(line),
    wait: async () => {},
  });
  return { pid: host.pid, said, brokers, stopped, started, installs, containers, built, versions, control };
};

describe('gateway up', () => {
  it('starts the broker on the host and the gateway in a container that reaches it by the host name', async () => {
    const { control, pid, started, installs } = machine();
    await control.up();
    assert.equal(pid.recorded(), 501);
    assert.deepEqual(installs, [['harness-tools', '1.4.5', '19.6.1']]);
    const spec = started[0];
    assert.equal(spec?.env.OMP_AUTH_BROKER_URL, 'http://host.lima.internal:8765');
    assert.equal(spec?.secrets.OMP_AUTH_BROKER_TOKEN, 'broker-token');
    assert.equal(spec?.env.OMP_AUTH_BROKER_TOKEN, undefined);
    assert.equal(spec?.user, '501:20');
    assert.ok(spec?.mounts.includes('/home/.harness/gateway:/gateway:ro'));
    assert.ok(spec?.argv.includes('PATH=/opt/tools/omp-19.6.1-bun-1.4.5/bin:/usr/local/bin:/usr/bin:/bin'));
    assert.deepEqual(spec?.argv.slice(-7), ['omp', 'auth-gateway', 'serve', '--bind', '0.0.0.0:4000', '--clients', '/gateway/clients.json']);
  });

  it('refuses when a process it did not start holds the broker port, and names it', async () => {
    const { control, brokers, started } = machine({ heldBy: 69579 });
    await assert.rejects(control.up(), /127\.0\.0\.1:8765 is held by pid 69579 .*kill 69579/);
    assert.equal(brokers.size, 0);
    assert.equal(started.length, 0);
  });

  it('leaves a broker and gateway it already started running', async () => {
    const { control, brokers, started } = machine();
    await control.up();
    await control.up();
    assert.equal(brokers.size, 1);
    assert.equal(started.length, 1);
  });

  it('points at the broker log when the broker does not answer', async () => {
    const { control } = machine({ brokerAnswers: false });
    await assert.rejects(control.up(), /did not answer .*\/home\/\.harness\/broker\.log/);
  });

  it('points at the container logs when the gateway does not answer', async () => {
    const { control } = machine({ gatewayAnswers: false });
    await assert.rejects(control.up(), /docker logs harness-gateway/);
  });
});

describe('gateway down', () => {
  it('removes the gateway and stops the broker it started', async () => {
    const { control, pid, stopped, containers } = machine();
    await control.up();
    await control.down();
    assert.deepEqual(stopped, [501]);
    assert.equal(containers.size, 0);
    assert.equal(pid.recorded(), undefined);
  });

  it('says when neither the gateway nor the broker was running', async () => {
    const { control, said } = machine();
    await control.down();
    assert.deepEqual(said, ['gateway was not running', 'broker was not running']);
  });

  it('forgets a pidfile whose process is gone', async () => {
    const { control, pid, stopped } = machine();
    pid.record(42);
    await control.down();
    assert.deepEqual(stopped, []);
    assert.equal(pid.recorded(), undefined);
  });

  it('leaves a broker it did not start, and says how to stop it', async () => {
    const { control, said, stopped } = machine({ heldBy: 69579 });
    await control.down();
    assert.deepEqual(stopped, []);
    assert.match(said.join('\n'), /pid 69579 .*kill 69579/);
  });
});

describe('gateway status', () => {
  it('reports the broker and the gateway container', async () => {
    const { control } = machine();
    assert.deepEqual(await control.status(), ['broker not running', 'gateway not running']);
    await control.up();
    const [broker, gateway] = await control.status();
    assert.match(broker ?? '', /^broker running, pid 501/);
    assert.equal(gateway, 'gateway harness-gateway running');
  });
});

describe('gateway catch-up', () => {
  it('builds an image that is missing, and says so', async () => {
    const { control, built, said } = machine();
    await control.up();
    assert.deepEqual(built, ['harness-worker:w1']);
    assert.ok(said.includes('built harness-worker:w1'));
  });

  it('replaces a gateway started on another omp, and leaves a current one', async () => {
    const { control, started, versions, said } = machine();
    await control.up();
    await control.catchUp();
    assert.equal(started.length, 1);
    versions.omp = '19.7.0';
    await control.catchUp();
    assert.equal(started.length, 2);
    assert.match(said.join('\n'), /replacing harness-gateway: it ran an older image or omp/);
  });

  it('starts no gateway that was not running', async () => {
    const { control, started } = machine();
    await control.catchUp();
    assert.equal(started.length, 0);
  });

  it('says when it replaced an out-of-date proxy', async () => {
    const { control, said } = machine({ proxy: 'replaced' });
    await control.catchUp();
    assert.ok(said.includes('harness-proxy replaced: it ran an older image'));
  });
});
