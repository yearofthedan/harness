import { userInfo } from 'node:os';
import { connect } from 'node:net';
import { brokerPort, type Host } from '../gateway.ts';
import type { Run } from '../ports/process.ts';
import { text } from '../shell.ts';
import { commandLineHas, spawnDetached, terminate } from './processes.ts';

const stopLimitSeconds = 130;

const listening = (port: number) => new Promise<boolean>((resolve) => {
  const socket = connect({ host: '127.0.0.1', port, timeout: 1000 });
  const done = (open: boolean) => {
    socket.destroy();
    resolve(open);
  };
  socket.on('connect', () => done(true)).on('error', () => done(false)).on('timeout', () => done(false));
});

const holder = (run: Run, port: number): number | undefined => {
  try {
    const pid = Number(text(run('lsof', ['-nP', '-t', `-iTCP:${port}`, '-sTCP:LISTEN'], { quiet: true })).split('\n')[0]);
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

export const brokerHost = (run: Run): Host => ({
  spawnBroker: (log) => {
    run('omp', ['--version'], { quiet: true });
    return spawnDetached('omp', ['auth-broker', 'serve'], log, 'omp auth-broker serve');
  },
  isBroker: (pid) => commandLineHas(run, pid, 'auth-broker'),
  stopBroker: async (pid) => {
    if (!await terminate(pid, { pollMs: 250, limitMs: stopLimitSeconds * 1000 })) {
      throw new Error(`broker pid ${pid} still running after ${stopLimitSeconds} seconds`);
    }
  },
  listening,
  holder: (port) => holder(run, port),
  brokerHealthy,
  brokerToken: () => text(run('omp', ['auth-broker', 'token'])),
  user: `${userInfo().uid}:${userInfo().gid}`,
});
