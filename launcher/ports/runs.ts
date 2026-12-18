import type { ChangeId } from '../domain/change.ts';
import type { RunRecord, Ship } from '../domain/run.ts';

export type RunStore = {
  changes(): ChangeId[];
  exists(id: ChangeId): boolean;
  read(id: ChangeId): RunRecord | undefined;
  write(record: RunRecord): void;
  dir(id: ChangeId): string;
  outbox(id: ChangeId): string;
  inbox(id: ChangeId): string;
  hasOutbox(id: ChangeId): boolean;
  makeInboxAndOutbox(id: ChangeId): void;
  ships(id: ChangeId): Ship[];
  logShip(id: ChangeId, ship: Ship): void;
  keepHistory(id: ChangeId, agent: Buffer): string;
  remove(id: ChangeId): void;
};
