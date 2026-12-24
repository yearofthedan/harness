import type { Activity } from './domain/activity.ts';
import { stepPrefix } from './app/wording.ts';
import { escape } from './dashboard-shell.ts';

export type RunView = { activity: Activity; state: string; output: string };

const shownRuns = 6;

const stepMark = (ended: number | undefined, last: boolean, state: string) => {
  if (ended === undefined) return '⏳';
  return last && state !== 'done' ? '✗' : '✓';
};

export const plainLines = (activity: Activity) =>
  activity.lines.filter((line) => !line.text.startsWith(stepPrefix)).map((line) => line.text).join('\n');

const steps = ({ activity, state }: RunView, now: number) => {
  const stepLines = activity.lines.filter((line) => line.text.startsWith(stepPrefix));
  if (stepLines.length === 0) return '';
  const running = state === 'running';
  const end = running ? now : (activity.lines.at(-1)?.at ?? now);
  const items = stepLines.map((step, index) => {
    const last = index === stepLines.length - 1;
    const ended = last ? (running ? undefined : end) : stepLines[index + 1]?.at;
    const seconds = Math.round(((ended ?? end) - step.at) / 1000);
    return `<li>${stepMark(ended, last, state)} ${escape(step.text.slice(stepPrefix.length))} <small>${seconds}s</small></li>`;
  });
  return `<ol class="steps">${items.join('')}</ol>`;
};

const runEntry = (view: RunView, now: number) => {
  const { activity, state, output } = view;
  const when = new Date(activity.started).toLocaleTimeString();
  const mark = state.startsWith('failed') ? 'failed' : state;
  return `<details id="run-${activity.started}-${activity.pid}" class="run ${escape(mark)}"${state === 'running' ? ' open' : ''}><summary><small>${escape(when)}</small> ${escape(activity.argv.join(' '))}: `
    + `${escape(state)}</summary>${steps(view, now)}${output ? `<pre>${escape(output)}</pre>` : ''}</details>`;
};

export const runList = (runs: RunView[], now: number) => {
  const [latest = '', earlier = ''] = [runs.slice(0, shownRuns), runs.slice(shownRuns)]
    .map((entries) => entries.map((entry) => runEntry(entry, now)).join(''));
  return `${latest || '<p>none yet</p>'}`
    + (earlier && `<details id="earlier-runs" class="run"><summary>${runs.length - shownRuns} earlier</summary>${earlier}</details>`);
};
