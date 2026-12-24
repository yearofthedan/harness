import type { LessonInbox } from './domain/lessons.ts';
import { escape } from './dashboard-shell.ts';

export const lessonsPanel = (inboxes: LessonInbox[]) => {
  const total = inboxes.reduce((sum, inbox) => sum + inbox.waiting, 0);
  if (total === 0) return '<small>no incidents waiting</small>';
  return `<details id="lessons" class="run"><summary>${total} incident${total === 1 ? '' : 's'} waiting</summary>`
    + `<dl>${inboxes.map(({ from, waiting }) => `<dt>${waiting}</dt><dd>${escape(from)}</dd>`).join('')}</dl></details>`;
};
