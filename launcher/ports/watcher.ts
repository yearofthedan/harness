import type { PidRecord } from './process.ts';

export type WatchHost = {
  spawnWatcher(): number;
  log: string;
  pid: PidRecord;
  isWatcher(pid: number): boolean;
  stop(pid: number): Promise<void>;
};
