import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Tools } from '../domain/run.ts';
import type { Git } from '../ports/git.ts';
import type { Run } from '../ports/process.ts';
import type { RunStore } from '../ports/runs.ts';
import type { WorkerTokens } from '../ports/worker-tokens.ts';
import type { Runtime } from '../ports/runtime.ts';
import { stepPrefix } from './wording.ts';
import type { CheckedEnvironment, Environment } from '../ports/environment.ts';

export type Plugin = 'ponytail' | 'snippets';

export type Identity = { name: string; email: string };

export type Setup = {
  run: Run;
  tools: () => Tools;
  archive: (plugin: Plugin, ref: string) => Buffer;
  runtime: Runtime;
  git: Git;
  tokens: WorkerTokens;
  runs: RunStore;
  models: string[];
  settings: () => string;
  identity: () => Identity | undefined;
  environment: {
    check(workspace: string, repo: string): CheckedEnvironment;
    build(workspace: string, repo: string, checked: CheckedEnvironment): Environment;
  };
  workerImage: string;
  layer: string;
  proxyImage: string;
  confirm: (question: string) => boolean;
  say: (line: string) => void;
};

export const step = (setup: Setup, text: string) => setup.say(`${stepPrefix}${text}`);

export const scratch = (prefix: string) => mkdtempSync(join(tmpdir(), `harness-${prefix}-`));

export const environmentAt = (setup: Setup, repository: string, rev: string, repo: string): Environment => {
  const workspace = scratch('environment');
  try {
    setup.run('tar', ['-x', '-C', workspace], { input: setup.git.archive(repository, rev), quiet: true });
    const checked = setup.environment.check(workspace, repo);
    step(setup, `building the environment of ${repo} at ${rev.slice(0, 7)}`);
    return setup.environment.build(workspace, repo, checked);
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
};
