export type Refusal = { at: number; worker: string; host: string };

const hostPattern = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]([a-z0-9-]{0,61}[a-z0-9])?$/;

// Reads one host name, also from a pasted URL. Names under `.internal` are how a container runtime names your machine, so no worker
// may be allowed one.
export const hostName = (text: string): string => {
  const host = text.trim().toLowerCase().replace(/^https:\/\//, '').replace(/[/?#].*$/, '').replace(/:443$/, '').replace(/\.$/, '');
  if (!hostPattern.test(host)) throw new Error(`${text} is not a host name: write one such as api.example.com, without wildcards`);
  if (/\.(internal|local|localhost)$/.test(host)) throw new Error(`${host} names a machine on your own network, which workers can't be allowed to reach`);
  return host;
};

const refusal = (line: string): Refusal[] => {
  try {
    const { at, worker, host } = JSON.parse(line);
    return typeof at === 'number' && typeof worker === 'string' && typeof host === 'string' ? [{ at, worker, host }] : [];
  } catch {
    return [];
  }
};

// The hosts the proxy's log says it refused a worker, the latest first, without those it has been allowed since.
export const refusedHosts = (log: string, worker: string, allowed: string[]): string[] => {
  const hosts = log.split('\n').flatMap(refusal).filter((refused) => refused.worker === worker)
    .sort((a, b) => b.at - a.at).map(({ host }) => host);
  return [...new Set(hosts)].filter((host) => !allowed.includes(host));
};
