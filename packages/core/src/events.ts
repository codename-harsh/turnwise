/**
 * The queue is stored as a list of things that happened, never as "current number = 13".
 * Every event names its token. Two desks that both press Next at 12 both record
 * "call token 13", so merging them gives 13 and not 14.
 */
export type EventBody =
  | { type: 'issue'; token: string; lane: string; n: number; urgent?: boolean }
  | { type: 'call'; token: string }
  | { type: 'finish'; token: string }
  | { type: 'skip'; token: string }
  | { type: 'return'; token: string }
  | { type: 'arrive'; token: string }
  | { type: 'leave'; token: string }
  | { type: 'pause'; minutes: number }
  | { type: 'resume' }
  | { type: 'close' }
  | { type: 'reopen' }
  | { type: 'undo'; event: string };

export type EventType = EventBody['type'];

export interface QueueEvent {
  /** Created on the device. Sending the same event twice is harmless. */
  id: string;
  device: string;
  /** Decides the order. See clock.ts. */
  hlc: string;
  /** Real time in ms. Used for durations, never for ordering. */
  at: number;
  body: EventBody;
}

const ID = /^[\w-]{6,64}$/;
const TOKEN_EVENTS = new Set<EventType>(['call', 'finish', 'skip', 'return', 'arrive', 'leave']);
const BARE_EVENTS = new Set<EventType>(['resume', 'close', 'reopen']);

/** Checks an event body from the network and returns a clean copy, or null. */
export function parseBody(value: unknown): EventBody | null {
  if (typeof value !== 'object' || value === null) return null;
  const v = value as Record<string, unknown>;
  const type = v.type as EventType;
  const isId = (x: unknown): x is string => typeof x === 'string' && ID.test(x);

  if (type === 'issue') {
    const okLane = typeof v.lane === 'string' && /^[A-Z]{1,2}$/.test(v.lane);
    const okNumber = Number.isInteger(v.n) && (v.n as number) > 0 && (v.n as number) < 10_000;
    if (!isId(v.token) || !okLane || !okNumber) return null;
    return { type, token: v.token, lane: v.lane as string, n: v.n as number, ...(v.urgent === true && { urgent: true }) };
  }
  if (TOKEN_EVENTS.has(type)) return isId(v.token) ? ({ type, token: v.token } as EventBody) : null;
  if (BARE_EVENTS.has(type)) return { type } as EventBody;
  if (type === 'pause') {
    const ok = Number.isInteger(v.minutes) && (v.minutes as number) > 0 && (v.minutes as number) <= 480;
    return ok ? { type, minutes: v.minutes as number } : null;
  }
  if (type === 'undo') return isId(v.event) ? { type, event: v.event } : null;
  return null;
}

const ALPHABET = '23456789abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ';

/** 55^14 is about 81 bits. A patient's link is their only key, so it must not be guessable. */
export function newId(length = 14): string {
  let id = '';
  while (id.length < length) {
    for (const byte of crypto.getRandomValues(new Uint8Array(length * 2))) {
      // Bytes past the last full multiple would make early letters more likely.
      if (byte < 220 && id.length < length) id += ALPHABET[byte % 55];
    }
  }
  return id;
}

/** The first desk prints plain numbers. Every other desk has its own letter, so offline desks never clash. */
export const tokenLabel = (lane: string, n: number): string => (lane === 'A' ? String(n) : `${lane}-${n}`);
