import type { Image } from './images.ts';
import type { Forward } from '../domain/run.ts';

export type GatewaySpec = {
  name: string; image: string; argv: string[]; env: Record<string, string>; secrets: Record<string, string>; mounts: string[];
  user: string; version: string;
};

export type Runtime = {
  ensureImage(image: Image, context: string, args?: Record<string, string>): boolean;
  hasImage(ref: string): boolean;
  startRelays(change: string, worker: string, ports: Forward[], image: string): Forward[];
  removeRelays(change: string): void;
  ensureProxy(image: string, reach: { hosts: string; log: string }): 'kept' | 'started' | 'replaced';
  version(container: string): string | undefined;
  startGateway(spec: GatewaySpec): void;
  state(container: string): string | undefined;
  installTools(image: string, argv: string[]): void;
  startWorker(container: string, change: string, image: string, mounts: string[]): void;
  startRunner(container: string, image: string): void;
  start(container: string): void;
  exec(container: string, argv: string[], input?: Buffer | string): Buffer;
  output(container: string, argv: string[]): string;
  stream(container: string, argv: string[]): void;
  passes(container: string, argv: string[]): boolean;
  attach(container: string): void;
  remove(container: string, options?: { keepVolume?: boolean }): void;
  list(): Container[];
  imageId(image: string): string;
  uid(image: string, user: string): string | undefined;
};

export type Container = { change: string; state: string; age?: string; oomKilled: boolean };
