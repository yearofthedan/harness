import { cpSync, existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { Image } from './images.ts';
import { portOffset, type Runtime } from './runtime.ts';
import type { Commands } from './ports/process.ts';

export const devcontainerCli = '@devcontainers/cli@0.93.0';

export type Command = string | string[];

export type Environment = { image: string; forwardPorts: number[]; postCreate: Command[] };

const highestPort = 65535 - portOffset;

const accepted = new Set([
  'name', 'image', 'build', 'features', 'forwardPorts', 'postCreateCommand', 'customizations', 'portsAttributes',
  'otherPortsAttributes', 'configFilePath', 'remoteUser',
]);

const featureRunTimeFields = [
  'mounts', 'privileged', 'init', 'capAdd', 'securityOpt', 'entrypoint', 'onCreateCommand', 'updateContentCommand',
  'postStartCommand', 'postAttachCommand',
];

const environmentVariableFields = new Set(['containerEnv', 'remoteEnv']);

const sets = (value: unknown): boolean => {
  if (value === undefined || value === null || value === false || value === '') return false;
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === 'object') return Object.keys(value).length > 0;
  return true;
};

type Configuration = Record<string, unknown>;

export type DevcontainerRead = {
  configuration: Configuration;
  featuresConfiguration?: { featureSets?: { features?: Configuration[] }[] };
  mergedConfiguration: Configuration;
};

export type CheckedEnvironment = Omit<Environment, 'image'> & { user?: string };

const refusal = (field: string) => environmentVariableFields.has(field)
  ? `${field}: a worker's environment variables come from the harness alone, which never gives a worker a token`
  : field;

const refusals = (config: DevcontainerRead): string[] => {
  const fromOwn = Object.entries(config.configuration).filter(([field, value]) => !accepted.has(field) && sets(value))
    .map(([field]) => refusal(field));
  const fromFeatures = (config.featuresConfiguration?.featureSets ?? []).flatMap((set) => set.features ?? [])
    .flatMap((feature) => {
      const fields = featureRunTimeFields.filter((field) => sets(feature[field]));
      return fields.length > 0 ? [`${fields.join(', ')}, from the feature ${String(feature.id)}: remove that feature`] : [];
    });
  return [...fromOwn, ...fromFeatures];
};

const forwardablePorts = (repo: string, merged: Configuration): number[] => {
  const ports = (merged.forwardPorts ?? []) as unknown[];
  for (const port of ports) {
    if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > highestPort) {
      throw new Error(`${repo}'s devcontainer.json forwards ${JSON.stringify(port)}; the harness forwards port numbers `
        + `from 1 to ${highestPort} on the worker's own localhost`);
    }
  }
  return ports as number[];
};

const isCommand = (command: unknown): command is Command =>
  typeof command === 'string' || (Array.isArray(command) && command.every((part) => typeof part === 'string'));

const runnablePostCreate = (repo: string, merged: Configuration): Command[] => {
  const commands = (merged.postCreateCommands ?? []) as unknown[];
  if (!commands.every(isCommand)) {
    throw new Error(`${repo}'s devcontainer.json has a postCreateCommand of named parallel commands; `
      + 'the harness runs a string or an argument list');
  }
  return commands;
};

export const environmentOf = (repo: string, config: DevcontainerRead): CheckedEnvironment => {
  const refused = refusals(config);
  if (refused.length > 0) {
    throw new Error(`${repo}'s devcontainer.json sets what the harness doesn't apply, so a worker would run differently `
      + `from your editor; remove these:\n${refused.map((line) => `  ${line}`).join('\n')}`);
  }
  const { remoteUser } = config.configuration;
  const user = typeof remoteUser === 'string' && remoteUser !== '' ? { user: remoteUser } : {};
  const merged = config.mergedConfiguration;
  return { forwardPorts: forwardablePorts(repo, merged), postCreate: runnablePostCreate(repo, merged), ...user };
};

type EnvironmentSetup = { commands: Commands; runtime: Runtime; layer: Image; defaults: Image; context: string; scratch: () => string };

const configured = (workspace: string) =>
  existsSync(join(workspace, '.devcontainer', 'devcontainer.json')) || existsSync(join(workspace, '.devcontainer.json'));

const workerUid = '1000';

const requireWorkerUser = (runtime: Runtime, image: string, repo: string, user: string) => {
  const uid = runtime.uid(image, user);
  if (uid === workerUid) return;
  const actual = uid === undefined ? `its image has no user ${user}` : `${user} is uid ${uid}`;
  throw new Error(`${repo}'s devcontainer.json sets remoteUser ${user}, but ${actual} and a worker runs as uid `
    + `${workerUid}; set remoteUser to the image's uid ${workerUid} user, or remove it`);
};

export const environments = ({ commands: { run, read }, runtime, layer, context, defaults, scratch }: EnvironmentSetup) => {
  const cli = (args: string[]) => JSON.parse(read('npx', ['--yes', devcontainerCli, ...args], { quiet: true }));

  const tag = (ref: string) => ref.split(':')[1] ?? '';

  const check = (workspace: string, repo: string): CheckedEnvironment => {
    if (!configured(workspace)) cpSync(defaults.dir, join(workspace, '.devcontainer'), { recursive: true });
    return environmentOf(repo, cli(['read-configuration', '--workspace-folder', workspace, '--include-merged-configuration',
      '--include-features-configuration']));
  };

  const build = (workspace: string, repo: string, checked: CheckedEnvironment, ref?: string): Environment => {
    const base = `harness-env-${repo}`;
    run('npx', ['--yes', devcontainerCli, 'build', '--workspace-folder', workspace, '--image-name', base], { terminal: true });
    const { user, ...found } = checked;
    if (user !== undefined) requireWorkerUser(runtime, base, repo, user);
    const worker = `harness-worker-${repo}`;
    const image = ref ?? `${worker}:${runtime.imageId(base).replace(/^sha256:/, '').slice(0, 12)}-${tag(layer.ref)}`;
    runtime.ensureImage({ ...layer, name: image.split(':')[0] ?? worker, ref: image }, context, { BASE: base });
    return { ...found, image };
  };

  const defaultImage = `harness-worker:${tag(defaults.ref)}-${tag(layer.ref)}`;

  return {
    check,
    build: (workspace: string, repo: string, checked: CheckedEnvironment) => build(workspace, repo, checked),
    defaultImage,
    ensureDefault(): boolean {
      if (runtime.hasImage(defaultImage)) return false;
      const workspace = scratch();
      try {
        build(workspace, 'default', check(workspace, 'default'), defaultImage);
      } finally {
        rmSync(workspace, { recursive: true, force: true });
      }
      return true;
    },
  };
};
