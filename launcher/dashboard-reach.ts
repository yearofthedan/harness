import { escape } from './dashboard-shell.ts';

export type Reach = { hosts: string; grants: string[]; roles: Record<string, string> | undefined };

// The proxy's allow file holds one pattern a line. A pattern for a single host reads as that host.
const hostNames = (allowed: string) => allowed.split('\n').map((line) => line.trim())
  .filter((line) => line !== '' && !line.startsWith('#'))
  .map((pattern) => /^\^(?:[\w-]|\\\.)+\$$/.test(pattern) ? pattern.slice(1, -1).replaceAll('\\.', '.') : pattern);

const codes = (values: string[]) => values.map((value) => `<code>${escape(value)}</code>`).join('<br>');

const roleList = (roles: Reach['roles']) => {
  if (roles === undefined) return '<small>modelRoles is written in a form this page cannot read</small>';
  const entries = Object.entries(roles);
  if (entries.length === 0) return '<small>none set, so omp picks</small>';
  return `<dl>${entries.map(([role, model]) => `<dt>${escape(role)}</dt><dd><code>${escape(model)}</code></dd>`).join('')}</dl>`;
};

export const reachPanel = ({ hosts, grants, roles }: Reach) =>
  '<details id="reach" class="run"><summary>hosts and models</summary>'
  + `<h4>hosts workers can reach</h4>${codes(hostNames(hosts)) || '<small>none</small>'}`
  + '<br><small>through the proxy, which refuses every other host. Workers also reach the model gateway and each other. '
  + 'Image builds are not limited.</small>'
  + `<h4>models the gateway allows</h4>${codes(grants) || '<small>none</small>'}`
  + '<br><small>fixed when a worker starts</small>'
  + `<h4>models your worker settings pick</h4>${roleList(roles)}`
  + '<small>change them with <code>harness settings</code></small></details>';
