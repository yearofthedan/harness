import { timingSafeEqual } from 'node:crypto';
import type { Activity } from './domain/activity.ts';
import { hostName } from './domain/reach.ts';
import type { LessonInbox } from './domain/lessons.ts';
import type { Peek, Worker } from './app/workers/harness.ts';
import type { Reach } from './dashboard-reach.ts';
import { homePage, requestPage } from './dashboard-page.ts';
import { plainLines } from './dashboard-runs.ts';

type DashboardSetup = {
  token: string;
  port: number;
  workers: () => Worker[];
  gateway: () => Promise<string[]>;
  peek: (id: string) => Peek;
  transcript: (id: string, session: string) => Buffer;
  activities: () => Activity[];
  alive: (pid: number) => boolean;
  spawn: (argv: string[], output: (chunk: string) => void) => number | undefined;
  reach: () => Reach;
  lessons: () => LessonInbox[];
  autoShip: () => string[];
  setAutoShip: (repo: string, on: boolean) => void;
  requestOutput: (id: string, n: number) => string | undefined;
  now?: () => number;
};

export type Request = { method: string; url: string; headers: Record<string, string | undefined>; body: string };
type Response = { status: number; headers: Record<string, string>; body: string | Buffer };

const actions: Record<string, { branch: boolean; argv: (id: string) => string[] }> = {
  refresh: { branch: false, argv: (id) => ['refresh', id] },
  ship: { branch: true, argv: (id) => ['ship', id] },
  discard: { branch: false, argv: (id) => ['discard', id] },
};

const hostActions = ['allow', 'disallow'];

const same = (a: string | undefined, b: string) =>
  a !== undefined && a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

const cookie = (header: string | undefined) =>
  header?.split(';').map((part) => part.trim().split('=')).find(([name]) => name === 'harness_token')?.[1];

const page = (status: number, body: string | Buffer, headers: Record<string, string> = {}): Response =>
  ({ status, headers: { 'content-type': 'text/html; charset=utf-8', ...headers }, body });

const backHome = () => page(303, '', { location: '/' });

const repos = (workers: Worker[], listed: string[]) => [...new Set([...workers.map((worker) => worker.repo), ...listed])].sort();

const runState = (setup: DashboardSetup, activity: Activity) => {
  if (activity.exit !== undefined) return activity.exit === 0 ? 'done' : `failed (${activity.exit})`;
  return setup.alive(activity.pid) ? 'running' : 'stopped';
};

const peekOrNone = (setup: DashboardSetup, id: string): Peek => {
  try {
    return setup.peek(id);
  } catch {
    return { files: [] };
  }
};

const transcriptPage = (setup: DashboardSetup, url: URL) => {
  const id = url.searchParams.get('change') ?? '';
  const session = url.searchParams.get('session') ?? '';
  if (!setup.workers().some((worker) => worker.id === id) || !peekOrNone(setup, id).files.includes(session)) {
    return page(404, 'no such transcript');
  }
  return page(200, setup.transcript(id, session));
};

const requestOutputPage = (setup: DashboardSetup, url: URL) => {
  const id = url.searchParams.get('change') ?? '';
  const n = Number(url.searchParams.get('n'));
  const worker = setup.workers().find((candidate) => candidate.id === id);
  const output = worker?.requests.some((asked) => asked.n === n) ? setup.requestOutput(id, n) : undefined;
  return output === undefined ? page(404, 'no such request output') : page(200, requestPage(id, n, output));
};

const setAutoShip = (setup: DashboardSetup, form: URLSearchParams) => {
  const repo = form.get('repo') ?? '';
  if (!repos(setup.workers(), setup.autoShip()).includes(repo)) return page(400, 'not a repo with a change or on the auto-ship list');
  setup.setAutoShip(repo, form.get('on') === '1');
  return backHome();
};

const hostArgv = (name: string, id: string, text: string): string[] | undefined => {
  try {
    return [name, id, hostName(text)];
  } catch {
    return undefined;
  }
};

const actionArgv = (setup: DashboardSetup, form: URLSearchParams): string[] | undefined => {
  const name = form.get('action') ?? '';
  const id = form.get('change') ?? '';
  if (!setup.workers().some((worker) => worker.id === id)) return undefined;
  if (hostActions.includes(name)) return hostArgv(name, id, form.get('host') ?? '');
  const action = actions[name];
  if (!action) return undefined;
  const branch = action.branch ? (form.get('branch') ?? '').trim() : '';
  return [...action.argv(id), ...(branch ? [`--branch=${branch}`] : [])];
};

const launcher = (spawn: DashboardSetup['spawn']) => {
  const outputs = new Map<number, string>();
  const launch = (argv: string[]) => {
    let output = '';
    let known: number | undefined;
    known = spawn(argv, (chunk) => {
      output += chunk;
      if (known !== undefined) outputs.set(known, output);
    });
    if (known !== undefined) outputs.set(known, output);
  };
  return { launch, outputOf: (pid: number) => outputs.get(pid) };
};

const renderHome = async (setup: DashboardSetup, output: (pid: number) => string | undefined, now: number) => {
  const workers = setup.workers();
  const listed = setup.autoShip();
  const peeks = new Map(workers.map(({ id }) => [id, peekOrNone(setup, id)]));
  return page(200, homePage({
    token: setup.token,
    now,
    gateway: await setup.gateway(),
    workers,
    peek: (id) => peeks.get(id) ?? { files: [] },
    requestOutput: setup.requestOutput,
    reach: setup.reach(),
    lessons: setup.lessons(),
    autoShip: repos(workers, listed).map((repo) => ({ repo, on: listed.includes(repo) })),
    actions: Object.entries(actions).map(([name, { branch }]) => ({ name, branch })),
    runs: setup.activities().map((activity) => ({ activity, state: runState(setup, activity), output: output(activity.pid) ?? plainLines(activity) })),
  }));
};

const signIn = (token: string) =>
  page(303, '', { location: '/', 'set-cookie': `harness_token=${token}; HttpOnly; SameSite=Strict; Path=/` });

const refusal = (request: Request, token: string, hosts: string[]): Response | undefined => {
  if (!same(cookie(request.headers.cookie), token)) return page(403, 'Open the link harness dashboard printed.');
  if (request.method !== 'POST') return undefined;
  const origin = request.headers.origin;
  if (origin !== undefined && !hosts.map((host) => `http://${host}`).includes(origin)) return page(403, 'cross-site request');
  const form = new URLSearchParams(request.body);
  return same(form.get('token') ?? undefined, token) ? undefined : page(403, 'missing token');
};

const getRoute = (setup: DashboardSetup, url: URL, home: () => Promise<Response>): Promise<Response> | Response => {
  if (url.pathname === '/') return home();
  if (url.pathname === '/transcript') return transcriptPage(setup, url);
  if (url.pathname === '/request') return requestOutputPage(setup, url);
  return page(404, 'not found');
};

const postRoute = (setup: DashboardSetup, launch: (argv: string[]) => void, url: URL, form: URLSearchParams): Response => {
  if (url.pathname === '/auto-ship') return setAutoShip(setup, form);
  if (url.pathname !== '/action') return page(404, 'not found');
  const argv = actionArgv(setup, form);
  if (argv === undefined) return page(400, 'unknown action or change, or a host that can\'t be allowed: give one public name such as api.example.com');
  launch(argv);
  return backHome();
};

export const dashboard = (setup: DashboardSetup) => {
  const { token, port } = setup;
  const commands = launcher(setup.spawn);
  const now = setup.now ?? Date.now;
  const hosts = [`127.0.0.1:${port}`, `localhost:${port}`];

  return {
    async handle(request: Request): Promise<Response> {
      if (!hosts.includes(request.headers.host ?? '')) return page(421, 'harness dashboard answers only on 127.0.0.1');
      const url = new URL(request.url, `http://${request.headers.host}`);
      const given = url.searchParams.get('token') ?? undefined;
      if (request.method === 'GET' && url.pathname === '/' && same(given, token)) return signIn(token);
      const refused = refusal(request, token, hosts);
      if (refused) return refused;
      if (request.method === 'GET') return getRoute(setup, url, () => renderHome(setup, commands.outputOf, now()));
      if (request.method !== 'POST') return page(404, 'not found');
      return postRoute(setup, commands.launch, url, new URLSearchParams(request.body));
    },
  };
};
