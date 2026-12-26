import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { hostName, nameableContainer, refusedHosts } from './reach.ts';

describe('hostName', () => {
  it('reads a host, also from a pasted URL', () => {
    for (const text of ['api.example.com', ' API.example.com. ', 'https://api.example.com/v1?x=1', 'api.example.com:443']) {
      assert.equal(hostName(text), 'api.example.com');
    }
    assert.equal(hostName('xn--bcher-kva.example'), 'xn--bcher-kva.example');
  });

  it('refuses anything but one full host name', () => {
    for (const text of ['', '--yes', '*.example.com', 'localhost', '10.0.0.1', '[::1]', 'a b.com', 'api.example.com:8080', 'http://example.com',
      'a.com\nb.com', '-a.com', 'user@example.com', `${'a'.repeat(64)}.com`]) {
      assert.throws(() => hostName(text), /is not a host name/, text);
    }
  });

  it('refuses the names of your own machine and network', () => {
    for (const text of ['host.lima.internal', 'host.docker.internal', 'printer.local', 'app.localhost']) {
      assert.throws(() => hostName(text), /your own network/, text);
    }
  });
});

describe('refusedHosts', () => {
  const day = 24 * 60 * 60_000;
  const log = (...refused: [number, string][]) => refused.map(([at, host]) => JSON.stringify({ at, host })).concat('Error: noise', 'null', '{"at":5}').join('\n');

  it('lists the hosts refused in the last day once each, the latest first, without those allowed since', () => {
    const refused = log([day, 'one.com'], [day + 1, 'two.com'], [day + 2, 'one.com'], [1, 'old.com']);
    assert.deepEqual(refusedHosts(refused, [], day + 5), ['one.com', 'two.com']);
    assert.deepEqual(refusedHosts(refused, ['one.com'], day + 5), ['two.com']);
    assert.deepEqual(refusedHosts('', [], day), []);
  });

  it('leaves out a name that could not be allowed', () => {
    assert.deepEqual(refusedHosts(log([1, '10.0.0.1'], [2, 'a_b.com'], [3, 'host.docker.internal'], [4, 'one.com']), [], 5), ['one.com']);
  });

  it('leaves out the catalog omp fetches at every start', () => {
    assert.deepEqual(refusedHosts(log([1, 'catalog.stencil.so'], [2, 'one.com']), [], 5), ['one.com']);
  });

  it('keeps the latest twenty of a flood', () => {
    const hosts = refusedHosts(log(...Array.from({ length: 500 }, (_, n): [number, string] => [n, `h${n}.com`])), [], 500);
    assert.deepEqual([hosts.length, hosts[0]], [20, 'h499.com']);
  });
});

describe('nameableContainer', () => {
  it('takes a container that DNS can name', () => {
    for (const name of ['harness-warp-a', 'harness-my.repo-a', 'harness-my_repo-a', `harness-${'a'.repeat(55)}`]) assert.equal(nameableContainer(name), true, name);
    for (const name of ['harness-warp-a-', 'harness-my.-repo-a', 'harness-my..repo', `harness-${'a'.repeat(56)}`]) assert.equal(nameableContainer(name), false, name);
  });
});
