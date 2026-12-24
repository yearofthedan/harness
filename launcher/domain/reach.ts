type Refusal = { at: number; host: string };

const recentMs = 24 * 60 * 60_000;
const shownHosts = 20;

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
    const { at, host } = JSON.parse(line);
    return typeof at === 'number' && typeof host === 'string' ? [{ at, host }] : [];
  } catch {
    return [];
  }
};

// The latest hosts the proxy's log says it refused a worker in the last day, without those it has been allowed since.
export const refusedHosts = (log: string, allowed: string[], now: number): string[] => {
  const hosts = log.split('\n').flatMap(refusal).filter(({ at }) => now - at < recentMs)
    .sort((a, b) => b.at - a.at).map(({ host }) => host);
  return [...new Set(hosts)].filter((host) => !allowed.includes(host)).slice(0, shownHosts);
};
