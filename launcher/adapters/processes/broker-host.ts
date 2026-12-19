import { userInfo } from 'node:os';
import { connect } from 'node:net';
import { join } from 'node:path';
import type { BrokerHost } from '../../ports/broker.ts';
import type { Commands, Read } from '../../ports/process.ts';
import { pidFile } from './pid-file.ts';
import { commandLineHas, spawnDetached, terminate } from './processes.ts';
import { brokerPort } from '../../domain/addresses.ts';

const stopLimitSeconds = 130;

const listening = (port: number) => new Promise<boolean>((resolve) => {
  const socket = connect({ host: '127.0.0.1', port, timeout: 1000 });
  const done = (open: boolean) => {
    socket.destroy();
    resolve(open);
  };
  socket.on('connect', () => done(true)).on('error', () => done(false)).on('timeout', () => done(false));
});

const holder = (read: Read, port: number): number | undefined => {
  try {
    const pid = Number(read('lsof', ['-nP', '-t', `-iTCP:${port}`, '-sTCP:LISTEN'], { quiet: true }).split('\n')[0]);
    return pid > 0 ? pid : undefined;
  } catch {
    return undefined;
  }
};

const brokerHealthy = async (): Promise<boolean> => {
  try {
    return (await fetch(`http://127.0.0.1:${brokerPort}/v1/healthz`, { signal: AbortSignal.timeout(1000) })).ok;
  } catch {
    return false;
  }
};

const logFile = (home: string) => join(home, 'broker.log');

export const brokerHost = ({ run, read }: Commands, home: string): BrokerHost => ({
  spawnBroker: () => {
    run('omp', ['--version'], { quiet: true });
    return spawnDetached('omp', ['auth-broker', 'serve'], logFile(home), 'omp auth-broker serve');
  },
  log: logFile(home),
  pid: pidFile(join(home, 'broker.pid')),
  isBroker: (pid) => commandLineHas(read, pid, 'auth-broker'),
  stopBroker: async (pid) => {
    if (!await terminate(pid, { pollMs: 250, limitMs: stopLimitSeconds * 1000 })) {
      throw new Error(`broker pid ${pid} still running after ${stopLimitSeconds} seconds`);
    }
  },
  listening,
  holder: (port) => holder(read, port),
  brokerHealthy,
  brokerToken: () => read('omp', ['auth-broker', 'token']),
  user: `${userInfo().uid}:${userInfo().gid}`,
});
