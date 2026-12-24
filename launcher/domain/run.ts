export type Tools = { omp: string; bun: string; ponytail: string; snippets: string; harness: string };

// shortcut: harness is optional for records written without it, use Tools when every run.json under ~/.harness/runs has it
export type RecordedTools = Omit<Tools, 'harness'> & { harness?: string };

export type Forward = { port: number; host: number };

export type RunRecord = {
  repo: string;
  change: string;
  base: string;
  image: string;
  layer?: string;
  settings?: string;
  ports?: Forward[];
  session: string;
  tools: RecordedTools;
  toolHistory: RecordedTools[];
  state: 'running' | 'stuck';
  stuck?: string;
  failures?: number;
};

export type Ship = {
  at: string; head: string; target: string; main: string; result: 'shipped' | 'failed' | 'refused' | 'conflict';
  commit?: string; files?: string[];
};

export const shipped = (ships: Ship[]): string => {
  const done = ships.filter((ship) => ship.result === 'shipped');
  const last = done.at(-1);
  return last === undefined ? '0 ships'
    : `${done.length} ship${done.length === 1 ? '' : 's'}, last ${last.commit?.slice(0, 7)} to ${last.target} at ${last.at}`;
};

export const leaseFor = (ships: Ship[], target: string): string =>
  ships.findLast((ship) => ship.result === 'shipped' && ship.target === target)?.commit ?? '';

export const alreadyShipped = (record: RunRecord, ships: Ship[], head: string): boolean =>
  head === record.base || ships.some((ship) => ship.result === 'shipped' && ship.head === head);

export const workerState = (record: RunRecord, container?: { state: string }): string =>
  record.state === 'stuck' ? 'stuck'
    : container === undefined ? 'missing' : container.state === 'exited' ? 'stopped' : container.state;

const stuckAfter = 2;

export const afterFailure = (record: RunRecord, failures: number, reason: string, conflict: boolean): RunRecord => {
  const count = failures + 1;
  return conflict || count >= stuckAfter ? { ...record, state: 'stuck', stuck: reason, failures: count } : { ...record, failures: count };
};

export const retriesRefusedPush = (failures: number, branch: string | undefined): boolean =>
  failures === 0 && branch === undefined;

export const afterShip = (record: RunRecord): RunRecord => {
  const { stuck: _cleared, ...rest } = record;
  return { ...rest, state: 'running', failures: 0 };
};
