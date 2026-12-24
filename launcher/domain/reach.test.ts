import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { hostName, refusedHosts } from './reach.ts';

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
  const log = [{ at: 1, worker: 'a', host: 'one.com' }, { at: 2, worker: 'b', host: 'two.com' }, { at: 3, worker: 'a', host: 'three.com' },
    { at: 4, worker: 'a', host: 'one.com' }].map((line) => JSON.stringify(line)).concat('Error: noise', 'null', '{"at":5}').join('\n');

  it("lists a worker's refused hosts once each, the latest first, without those allowed since", () => {
    assert.deepEqual(refusedHosts(log, 'a', []), ['one.com', 'three.com']);
    assert.deepEqual(refusedHosts(log, 'a', ['one.com']), ['three.com']);
    assert.deepEqual(refusedHosts('', 'a', []), []);
  });
});
