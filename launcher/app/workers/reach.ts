import { hostName, nameableContainer } from '../../domain/reach.ts';
import { load } from './load.ts';
import type { Setup } from './setup.ts';

export const allow = (setup: Setup, id: string, text: string) => {
  const host = hostName(text);
  const { container } = load(setup, id);
  if (!nameableContainer(container)) throw new Error(`the proxy can't recognise ${id} by name, so it can't have hosts of its own: a shorter change name that ends in a letter or digit can`);
  setup.reach.allow(container, host);
  if (setup.runtime.ensureProxy(setup.proxyImage, setup.reach.folders()) === 'replaced') setup.say('harness-proxy replaced: it ran an older image');
  setup.say(`${id} may reach ${host} over HTTPS until the change is done or discarded; to take it back: harness disallow ${id} ${host}`);
};

export const disallow = (setup: Setup, id: string, text: string) => {
  const host = hostName(text);
  const { container } = load(setup, id);
  if (!setup.reach.hosts(container).includes(host)) throw new Error(`${id} was not allowed ${host}`);
  setup.reach.disallow(container, host);
  setup.say(`${id} may no longer reach ${host}; a connection it already has open stays open`);
};
