export type Answer = { result: string; reason?: string; commit?: string; by?: number };

export type ShipRequest = { n: number; sent: number; done: boolean; answer?: Answer };

export const requestDone = (body: unknown): boolean =>
  typeof body === 'object' && body !== null && 'done' in body && body.done === true;
