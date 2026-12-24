import { hostName } from '../../domain/reach.ts';
import { load } from './load.ts';
import type { Setup } from './setup.ts';

export const allow = (setup: Setup, id: string, text: string) => {
  const host = hostName(text);
  const { container } = load(setup, id);
  const hosts = setup.reach.hosts(container);
  if (!hosts.includes(host)) setup.reach.set(container, [...hosts, host].sort());
  setup.runtime.ensureProxy(setup.proxyImage, setup.reach.folders());
  setup.say(`${id} may reach ${host} until it is done or discarded, or harness disallow ${id} ${host}`);
};

export const disallow = (setup: Setup, id: string, text: string) => {
  const host = hostName(text);
  const { container } = load(setup, id);
  const hosts = setup.reach.hosts(container);
  if (!hosts.includes(host)) throw new Error(`${id} was not allowed ${host}`);
  setup.reach.set(container, hosts.filter((allowed) => allowed !== host));
  setup.say(`${id} may no longer reach ${host}; a connection it already has open stays open`);
};
