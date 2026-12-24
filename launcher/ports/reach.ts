// The hosts each worker may reach beyond those every worker may, and the proxy's log of those it was refused. The proxy reads the
// one folder and writes the other.
export type ReachList = {
  hosts(container: string): string[];
  set(container: string, hosts: string[]): void;
  refusals(container: string): string;
  folders(): { hosts: string; log: string };
};
