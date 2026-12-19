import type { ChangeId } from '../domain/change.ts';
import type { ShipRequest } from '../domain/requests.ts';
import type { RunRecord, Ship } from '../domain/run.ts';

export type RunStore = {
  changes(): ChangeId[];
  exists(id: ChangeId): boolean;
  read(id: ChangeId): RunRecord | undefined;
  write(record: RunRecord): void;
  outbox(id: ChangeId): string;
  inbox(id: ChangeId): string;
  hasOutbox(id: ChangeId): boolean;
  makeInboxAndOutbox(id: ChangeId): void;
  ships(id: ChangeId): Ship[];
  logShip(id: ChangeId, ship: Ship): void;
  requests(id: ChangeId): ShipRequest[];
  requestOutput(id: ChangeId, n: number): string | undefined;
  clearRequestLog(id: ChangeId, n: number): string;
  noteWatched(id: ChangeId, at: number): void;
  acceptRequest(id: ChangeId, n: number): { done: boolean; bundled: boolean };
  answer(id: ChangeId, n: number, body: Record<string, unknown>): void;
  headBundle(id: ChangeId): string;
  writeHeadBundle(id: ChangeId, bundle: Buffer): void;
  candidateBundle(id: ChangeId): string;
  removeCandidateBundle(id: ChangeId): void;
  holdingShipLock<T>(id: ChangeId, work: () => T): T;
  keepHistory(id: ChangeId, agent: Buffer): string;
  remove(id: ChangeId): void;
};
