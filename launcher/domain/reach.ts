type Refusal = { at: number; host: string };

const recentMs = 24 * 60 * 60_000;
const shownHosts = 20;
// omp fetches its model catalog at every start and works without it, so a card does not offer it
const neverOffered = ['catalog.stencil.so'];

const hostPattern = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]([a-z0-9-]{0,61}[a-z0-9])?$/;

export const hostName = (text: string): string => {
  const host = text.trim().toLowerCase().replace(/^https:\/\//, '').replace(/[/?#].*$/, '').replace(/:443$/, '').replace(/\.$/, '');
  if (!hostPattern.test(host)) throw new Error(`"${text}" is not a host name: write one such as api.example.com, without a wildcard or a port`);
  if (/\.(internal|local|localhost)$/.test(host)) throw new Error(`${host} names a machine on your own network, which workers can't be allowed to reach`);
  return host;
};

export const nameableContainer = (container: string) => container.split('.').every((label) => /^[a-z0-9_]([a-z0-9_-]{0,61}[a-z0-9_])?$/.test(label));

const allowable = (host: string) => {
  try {
    return hostName(host) === host;
  } catch {
    return false;
  }
};

const refusal = (line: string): Refusal[] => {
  try {
    const { at, host } = JSON.parse(line);
    return typeof at === 'number' && typeof host === 'string' ? [{ at, host }] : [];
  } catch {
    return [];
  }
};

export const refusedHosts = (log: string, allowed: string[], now: number): string[] => {
  const hosts = log.split('\n').flatMap(refusal).filter(({ at }) => now - at < recentMs)
    .sort((a, b) => b.at - a.at).map(({ host }) => host);
  return [...new Set(hosts)].filter((host) => !allowed.includes(host) && !neverOffered.includes(host) && allowable(host)).slice(0, shownHosts);
};
