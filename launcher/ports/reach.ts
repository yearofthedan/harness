export type ReachList = {
  hosts(container: string): string[];
  allow(container: string, host: string): void;
  disallow(container: string, host: string): void;
  forget(container: string): void;
  refusals(container: string): string;
  folders(): { hosts: string; log: string };
};
