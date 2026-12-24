import type { RepoSource } from '../../domain/change.ts';
import { attach } from './attach.ts';
import { discard } from './discard.ts';
import { allow, disallow } from './reach.ts';
import { refresh } from './refresh.ts';
import type { Setup } from './setup.ts';
import { retire, ship } from './ship.ts';
import { start, type StartOptions } from './start.ts';
import { list, peek, requestOutput, transcript, workers } from './workers.ts';

export type { Identity, Plugin } from './setup.ts';
export type { Peek, Worker } from './workers.ts';

export const harness = (setup: Setup) => ({
  start: (source: RepoSource, options?: StartOptions) => start(setup, source, options),
  refresh: (id: string) => refresh(setup, id),
  attach: (id: string) => attach(setup, id),
  list: () => list(setup),
  workers: () => workers(setup),
  requestOutput: (id: string, n: number) => requestOutput(setup, id, n),
  peek: (id: string) => peek(setup, id),
  transcript: (id: string, session: string) => transcript(setup, id, session),
  discard: (id: string, options?: { yes?: boolean }) => discard(setup, id, options),
  ship: (id: string, options?: { branch?: string; request?: number }) => ship(setup, id, options),
  allow: (id: string, host: string) => allow(setup, id, host),
  disallow: (id: string, host: string) => disallow(setup, id, host),
  retire: (id: string) => retire(setup, id),
});
