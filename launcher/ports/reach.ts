// The hosts each worker may reach beyond those every worker may.
export type ReachList = {
  hosts(container: string): string[];
  set(container: string, hosts: string[]): void;
  folder(): string;
};
