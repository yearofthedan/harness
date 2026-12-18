import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const holder = (lock: string): number | undefined => {
  try {
    const pid = Number(readFileSync(lock, 'utf8').trim());
    return Number.isInteger(pid) && pid > 0 && alive(pid) ? pid : undefined;
  } catch {
    return undefined;
  }
};

// One ship at a time per change: two would share the change's verify container and candidate bundle.
export const holdingShipLock = <T>(dir: string, id: string, work: () => T): T => {
  const lock = join(dir, 'ship.lock');
  const take = () => writeFileSync(lock, `${process.pid}\n`, { flag: 'wx' });
  try {
    take();
  } catch {
    const busy = () => {
      const pid = holder(lock);
      return new Error(`${id} is being shipped already, by ${pid === undefined ? 'another process' : `pid ${pid}`}`);
    };
    if (holder(lock) !== undefined) throw busy();
    rmSync(lock, { force: true });
    try {
      take();
    } catch {
      throw busy();
    }
  }
  try {
    return work();
  } finally {
    rmSync(lock, { force: true });
  }
};
