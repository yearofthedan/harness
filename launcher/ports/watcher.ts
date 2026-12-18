export type WatchHost = {
  spawnWatcher(log: string): number;
  isWatcher(pid: number): boolean;
  stop(pid: number): Promise<void>;
};
