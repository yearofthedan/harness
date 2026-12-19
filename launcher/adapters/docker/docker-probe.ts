import type { Run } from '../../ports/process.ts';

export const dockerMissing =
  'harness needs the docker CLI. With Colima on a Mac: brew install docker, then colima start --runtime docker';
export const dockerStopped = 'docker reaches no container runtime. Start one: colima start --runtime docker';

export const dockerProblem = (run: Run): string | undefined => {
  try {
    run('docker', ['info'], { quiet: true });
    return undefined;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? dockerMissing : dockerStopped;
  }
};
