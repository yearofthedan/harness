import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { harness } from './harness.ts';
import { docker } from './runtime.ts';
import { run } from './shell.ts';

const usage = `usage: harness <command> [<repo>/<change>] [options]

  start <repo>/<change> [--from <git url>] [--base <rev>] [--detach]
  attach <repo>/<change>
  list
  finish <repo>/<change> [--yes]
  verify <repo>/<change>
  publish <repo>/<change> [--branch]`;

const confirm = (question: string): boolean => {
  process.stdout.write(`${question} [y/N] `);
  const answer = readFileSync(0, 'utf8').split('\n')[0] ?? '';
  return /^y(es)?$/i.test(answer.trim());
};

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    from: { type: 'string' },
    base: { type: 'string' },
    detach: { type: 'boolean' },
    yes: { type: 'boolean' },
    branch: { type: 'boolean' },
  },
});
const [command, id = ''] = positionals;

const h = harness({
  run,
  runtime: docker(run),
  home: process.env.HARNESS_HOME ?? join(homedir(), '.harness'),
  models: JSON.parse(readFileSync(join(import.meta.dirname, '..', 'gateway', 'models.json'), 'utf8')),
  gatewayHost: process.env.HARNESS_GATEWAY_HOST ?? 'host.lima.internal',
  workerImage: 'harness-worker',
  proxyImage: 'harness-proxy',
  confirm,
  say: (line) => console.log(line),
});

try {
  switch (command) {
    case 'start':
      h.start(id, { from: values.from, base: values.base });
      if (!values.detach) h.attach(id);
      break;
    case 'attach':
      h.attach(id);
      break;
    case 'list':
      for (const line of h.list()) console.log(line);
      break;
    case 'finish':
      h.finish(id, { yes: values.yes });
      break;
    case 'verify':
      if (!h.verify(id)) process.exitCode = 1;
      break;
    case 'publish':
      h.publish(id, { branch: values.branch });
      break;
    default:
      console.error(usage);
      process.exitCode = 2;
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
