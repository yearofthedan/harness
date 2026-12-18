import { copyFileSync, existsSync, lstatSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterFailure, afterShip, leaseFor, retriesRefusedPush, type Ship } from '../domain/run.ts';
import { writeAnswer } from '../requests.ts';
import { corepackCache, pnpmCache, pnpmStore } from '../runtime.ts';
import { load } from './load.ts';
import { holdingShipLock } from './ship-lock.ts';
import { environmentAt, type Setup, scratch, step } from './setup.ts';
import { agentFiles, argv, pack, shown } from './worker-container.ts';

type Outcome = { result: 'shipped'; commit: string; main: string } | { result: 'nothing'; main: string }
  | { result: 'failed'; reason: string } | { result: 'stuck'; reason: string };

type Attempt = ReturnType<typeof load> & { id: string; head: string; branch?: string; target: string; candidate: string };

const checkBranch = (setup: Setup, branch?: string) => {
  if (branch !== undefined && !setup.git.isBranchName(branch)) throw new Error(`${branch} is not a branch name`);
};

const exportHead = (setup: Setup, id: string): string => {
  const { runtime } = setup;
  const { dir, container, mirror } = load(setup, id);
  const dirty = runtime.output(container, ['git', '-C', '/work', 'status', '--porcelain']);
  if (dirty !== '') throw new Error(`${id} has uncommitted changes; commit or drop them first:\n${dirty}`);
  const commits = runtime.output(container, ['git', '-C', '/work', 'log', '--oneline', 'origin/main..HEAD']);
  if (commits === '') throw new Error(`${id}'s commits are all on main already; commit something to ship`);
  const bundle = join(dir, 'head.bundle');
  writeFileSync(bundle, runtime.exec(container, ['git', '-C', '/work', 'bundle', 'create', '-', 'HEAD', '^origin/main']));
  setup.git.verifyBundle(mirror, bundle);
  setup.say(commits);
  return runtime.output(container, ['git', '-C', '/work', 'rev-parse', 'HEAD']);
};

const withErrorNote = <T>(note: string, work: () => T): T => {
  try {
    return work();
  } catch (error) {
    throw new Error(`${error instanceof Error ? error.message : String(error)}\n${note}`);
  }
};

const passes = (setup: Setup, id: string, checkout: string, commit: string, repo: string): boolean => {
  const { runtime } = setup;
  const runner = `harness-verify-${id.replace('/', '-')}`;
  try {
    const environment = environmentAt(setup, checkout, commit, repo);
    runtime.remove(runner);
    runtime.startRunner(runner, environment.image, [pnpmStore, pnpmCache, corepackCache]);
    runtime.exec(runner, ['tar', '-x', '--warning=no-unknown-keyword', '-C', '/work'], pack(setup, checkout));
    return environment.postCreate.every((command) => {
      step(setup, `postCreateCommand: ${shown(command)}`);
      return runtime.passes(runner, argv(command));
    }) && runtime.passes(runner, ['harness-verify']);
  } finally {
    runtime.remove(runner);
  }
};

const log = (setup: Setup, attempt: Attempt, ship: Omit<Ship, 'at' | 'head' | 'target'>) =>
  setup.runs.logShip(attempt.changeId, { at: new Date().toISOString(), head: attempt.head, target: attempt.target, ...ship });

const failed = (setup: Setup, attempt: Pick<Attempt, 'id' | 'record' | 'save'>, failures: number, reason: string, conflict: boolean): Outcome => {
  const next = afterFailure(attempt.record, failures, reason, conflict);
  attempt.save(next);
  if (next.state === 'stuck') {
    setup.say(`${attempt.id} is stuck: ${reason}`);
    return { result: 'stuck', reason };
  }
  setup.say(`${attempt.id} not shipped: ${reason}`);
  return { result: 'failed', reason };
};

const refusal = ({ id, branch }: Attempt) => branch
  ? `${branch} refused the push; git printed why when ship ran`
  : `main refused the push; git printed why when ship ran. A repo that takes changes only by pull request `
    + `refuses pushes to main: harness ship ${id} --branch <name> pushes to a branch`;

const rebaseCheckPush = (setup: Setup, attempt: Attempt, failures: number, checkout: string): Outcome | 'again' => {
  const { git } = setup;
  const { id, record, mirror, candidate, target, branch } = attempt;
  const rebase = git.rebaseOntoMain(mirror, join(attempt.dir, 'head.bundle'), checkout);
  const { main } = rebase;
  if ('conflicts' in rebase) {
    log(setup, attempt, { main, result: 'conflict', files: rebase.conflicts });
    return failed(setup, attempt, failures, `rebase onto main ${main.slice(0, 7)} conflicts in ${rebase.conflicts.join(', ')}`, true);
  }
  const { commit } = rebase;
  if (commit === main) {
    setup.say(`${id}'s commits are already on main ${main.slice(0, 7)}; nothing to push`);
    return { result: 'nothing', main };
  }
  git.bundleCandidate(checkout, candidate);
  const whereRebased = `the change rebased onto main is in ${candidate}`;
  step(setup, `checking ${commit.slice(0, 7)} on main ${main.slice(0, 7)}`);
  if (!withErrorNote(whereRebased, () => passes(setup, id, checkout, commit, record.repo))) {
    log(setup, attempt, { main, result: 'failed', commit });
    setup.say(whereRebased);
    return failed(setup, attempt, failures, `the check failed on ${commit.slice(0, 7)}, main ${main.slice(0, 7)}`, false);
  }
  const lease = leaseFor(setup.runs.ships(attempt.changeId), target);
  git.keepCandidate(mirror, candidate, record.change);
  step(setup, `pushing ${commit.slice(0, 7)} to ${target}`);
  if (!git.pushed(mirror, commit, branch, lease)) {
    log(setup, attempt, { main, result: 'refused', commit });
    if (!retriesRefusedPush(failures, branch)) return failed(setup, attempt, failures, refusal(attempt), false);
    setup.say(`${id}: main refused the push; rebasing and checking again`);
    return 'again';
  }
  log(setup, attempt, { main, result: 'shipped', commit });
  rmSync(candidate, { force: true });
  git.fetchMirror(record.repo);
  attempt.save(afterShip(record));
  setup.say(`${id} shipped ${commit.slice(0, 7)} to ${target}`);
  return { result: 'shipped', commit, main };
};

const shipHead = (setup: Setup, id: string, head: string, branch?: string): Outcome => {
  const loaded = load(setup, id);
  const attempt: Attempt = {
    ...loaded, id, head, branch, target: branch ?? 'main', candidate: join(loaded.dir, 'candidate.bundle'),
  };
  for (let failures = loaded.record.failures ?? 0; ; failures = 1) {
    step(setup, `fetching the mirror of ${loaded.record.repo}`);
    setup.git.fetchMirror(loaded.record.repo);
    const checkout = scratch('ship');
    try {
      const outcome = rebaseCheckPush(setup, attempt, failures, checkout);
      if (outcome !== 'again') return outcome;
    } finally {
      rmSync(checkout, { recursive: true, force: true });
    }
  }
};

const requestLimit = 4096;

const request = (setup: Setup, id: string, n: number): { head: string; done: boolean } => {
  const { dir, changeId, mirror } = load(setup, id);
  const regular = (path: string) => existsSync(path) && lstatSync(path).isFile();
  const json = join(setup.runs.outbox(changeId), `${n}.json`);
  const given = join(setup.runs.outbox(changeId), `${n}.bundle`);
  if (!regular(json) || lstatSync(json).size > requestLimit) {
    throw new Error(`${id} request ${n}: ${n}.json must be a regular file of at most ${requestLimit} bytes`);
  }
  const body: unknown = JSON.parse(readFileSync(json, 'utf8'));
  const done = typeof body === 'object' && body !== null && 'done' in body && body.done === true;
  if (!regular(given)) {
    if (done) return { head: '', done };
    throw new Error(`${id} request ${n} has no ${n}.bundle`);
  }
  const bundle = join(dir, 'head.bundle');
  copyFileSync(given, bundle);
  setup.git.verifyBundle(mirror, bundle);
  const head = setup.git.bundleHead(bundle);
  if (!/^[0-9a-f]{40}$/.test(head)) throw new Error(`${id} request ${n}'s bundle has no HEAD`);
  return { head, done };
};

const answer = (setup: Setup, id: string, n: number, body: Record<string, unknown>) =>
  writeAnswer(setup.runs.inbox(load(setup, id).changeId), n, body);

export const retire = (setup: Setup, id: string) => {
  const { runtime } = setup;
  const { changeId, container } = load(setup, id);
  const history = setup.runs.keepHistory(changeId, runtime.exec(container, ['sh', '-c', agentFiles]));
  setup.say(`${id}'s agent lessons, sessions and ship log are in ${history}`);
  setup.tokens.revoke(container);
  runtime.removeRelays(id);
  runtime.remove(container);
  setup.runs.remove(changeId);
  setup.say(`${id} is done: its worker, token and run are removed`);
};

const shippedOrNothing = (outcome: Outcome) => outcome.result === 'shipped' || outcome.result === 'nothing';

// An attempt that throws is answered `failed` like a failed check, so the worker hears why instead of waiting, and
// repeated errors leave it stuck.
const shipHeadOrFail = (setup: Setup, id: string, head: string, branch?: string): Outcome => {
  try {
    return shipHead(setup, id, head, branch);
  } catch (error) {
    const loaded = load(setup, id);
    return failed(setup, { ...loaded, id }, loaded.record.failures ?? 0, error instanceof Error ? error.message : String(error), false);
  }
};

const shipRequest = (setup: Setup, id: string, n: number, branch?: string): boolean => {
  let asked: { head: string; done: boolean };
  try {
    asked = request(setup, id, n);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    answer(setup, id, n, { result: 'failed', reason });
    throw error;
  }
  const outcome: Outcome = asked.head === '' ? { result: 'nothing', main: '' } : shipHeadOrFail(setup, id, asked.head, branch);
  if (asked.done && shippedOrNothing(outcome)) {
    answer(setup, id, n, { ...outcome, result: 'done' });
    retire(setup, id);
    return true;
  }
  answer(setup, id, n, outcome);
  return shippedOrNothing(outcome);
};

export const ship = (setup: Setup, given: string, options: { branch?: string; request?: number } = {}): boolean => {
  checkBranch(setup, options.branch);
  const { record, dir } = load(setup, given);
  const id = `${record.repo}/${record.change}`;
  return holdingShipLock(dir, id, () => {
    if (options.request === undefined) return shippedOrNothing(shipHead(setup, id, exportHead(setup, id), options.branch));
    return shipRequest(setup, id, options.request, options.branch);
  });
};
