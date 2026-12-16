import { cpSync, existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { Image } from './images.ts';
import { portOffset, type Runtime } from './runtime.ts';
import { type Run, text } from './shell.ts';

export const devcontainerCli = '@devcontainers/cli@0.93.0';

export type Command = string | string[];

export type Environment = { image: string; forwardPorts: number[]; postCreate: Command[] };

const highestPort = 65535 - portOffset;

const accepted = new Set([
  'name', 'image', 'build', 'features', 'forwardPorts', 'postCreateCommands', 'customizations', 'portsAttributes',
  'otherPortsAttributes', 'configFilePath',
]);

const sets = (value: unknown): boolean => {
  if (value === undefined || value === null || value === false || value === '') return false;
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === 'object') return Object.keys(value).length > 0;
  return true;
};

type Configuration = Record<string, unknown>;

export const environmentOf = (repo: string, own: Configuration, merged: Configuration): Omit<Environment, 'image'> => {
  for (const [field, value] of Object.entries(merged)) {
    if (accepted.has(field) || !sets(value)) continue;
    const named = field.replace(/Commands$/, 'Command');
    const ours = named in own;
    const from = ours ? `${repo}'s devcontainer.json sets ${named}` : `one of the features in ${repo}'s devcontainer.json sets ${named}`;
    throw new Error(`${from}, which the harness doesn't apply, so a worker would run differently from your editor; `
      + `remove ${ours ? 'it' : 'that feature'}`);
  }
  const forwardPorts = (merged.forwardPorts ?? []) as unknown[];
  for (const port of forwardPorts) {
    if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > highestPort) {
      throw new Error(`${repo}'s devcontainer.json forwards ${JSON.stringify(port)}; the harness forwards port numbers `
        + `from 1 to ${highestPort} on the worker's own localhost`);
    }
  }
  const postCreate = (merged.postCreateCommands ?? []) as unknown[];
  for (const command of postCreate) {
    if (typeof command !== 'string' && !(Array.isArray(command) && command.every((part) => typeof part === 'string'))) {
      throw new Error(`${repo}'s devcontainer.json has a postCreateCommand of named parallel commands; `
        + 'the harness runs a string or an argument list');
    }
  }
  return { forwardPorts: forwardPorts as number[], postCreate: postCreate as Command[] };
};

export type EnvironmentSetup = { run: Run; runtime: Runtime; layer: Image; defaults: Image; context: string; scratch: () => string };

const configured = (workspace: string) =>
  existsSync(join(workspace, '.devcontainer', 'devcontainer.json')) || existsSync(join(workspace, '.devcontainer.json'));

export const environments = ({ run, runtime, layer, context, defaults, scratch }: EnvironmentSetup) => {
  const cli = (args: string[]) => JSON.parse(text(run('npx', ['--yes', devcontainerCli, ...args], { quiet: true })));

  const tag = (ref: string) => ref.split(':')[1] ?? '';

  const build = (workspace: string, repo: string, ref?: string): Environment => {
    if (!configured(workspace)) cpSync(defaults.dir, join(workspace, '.devcontainer'), { recursive: true });
    const read = cli(['read-configuration', '--workspace-folder', workspace, '--include-merged-configuration']);
    const found = environmentOf(repo, read.configuration, read.mergedConfiguration);
    const base = `harness-env-${repo}`;
    run('npx', ['--yes', devcontainerCli, 'build', '--workspace-folder', workspace, '--image-name', base], { terminal: true });
    const worker = `harness-worker-${repo}`;
    const image = ref ?? `${worker}:${runtime.imageId(base).replace(/^sha256:/, '').slice(0, 12)}-${tag(layer.ref)}`;
    runtime.ensureImage({ ...layer, name: image.split(':')[0] ?? worker, ref: image }, context, { BASE: base });
    return { ...found, image };
  };

  const defaultImage = `harness-worker:${tag(defaults.ref)}-${tag(layer.ref)}`;

  return {
    build: (workspace: string, repo: string) => build(workspace, repo),
    defaultImage,
    ensureDefault(): boolean {
      if (runtime.hasImage(defaultImage)) return false;
      const workspace = scratch();
      try {
        build(workspace, 'default', defaultImage);
      } finally {
        rmSync(workspace, { recursive: true, force: true });
      }
      return true;
    },
  };
};
