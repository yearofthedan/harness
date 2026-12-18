import type { RepoSource } from '../domain/change.ts';
import { attach } from './attach.ts';
import { discard } from './discard.ts';
import { refresh } from './refresh.ts';
import type { Setup } from './setup.ts';
import { retire, ship } from './ship.ts';
import { start, type StartOptions } from './start.ts';
import { list, requestOutput, sessions, transcript, workers } from './workers.ts';

export { missingIdentityFix, oomKilledNote, stepPrefix, stoppedNote } from './wording.ts';
export type { Identity, Plugin } from './setup.ts';
export type { Worker } from './workers.ts';

export const harness = (setup: Setup) => ({
  start: (source: RepoSource, options?: StartOptions) => start(setup, source, options),
  refresh: (id: string) => refresh(setup, id),
  attach: (id: string) => attach(setup, id),
  list: () => list(setup),
  workers: () => workers(setup),
  requestOutput: (id: string, n: number) => requestOutput(setup, id, n),
  sessions: (id: string) => sessions(setup, id),
  transcript: (id: string, session: string) => transcript(setup, id, session),
  discard: (id: string, options?: { yes?: boolean }) => discard(setup, id, options),
  ship: (id: string, options?: { branch?: string; request?: number }) => ship(setup, id, options),
  retire: (id: string) => retire(setup, id),
});
