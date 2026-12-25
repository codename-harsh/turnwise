import { predict, type Prediction, type PredictOptions } from './predict.ts';
import type { QueueState, TokenStatus } from './queue.ts';

/** One doctor with their own line of patients. */
export interface QueueInfo {
  id: string;
  doctor: string;
  averageMinutes: number;
}

export interface ClinicInfo {
  id: string;
  name: string;
  /** Short enough to read off a poster and type. Patients use it to find the clinic. */
  code: string;
  queues: QueueInfo[];
}

/** What one patient may see: their own token and counts, never another patient's link. */
export interface PatientView {
  clinic: { name: string; doctor: string };
  label: string;
  status: TokenStatus;
  urgent: boolean;
  arrived: boolean;
  nowServing: string | null;
  prediction: Prediction | null;
  pausedUntil: number | null;
  closed: boolean;
  /** When the desk last talked to the server. An old value means the numbers may be stale. */
  deskSeenAt: number | null;
  serverTime: number;
  /** False for someone who only typed the number. They may watch, but not cancel somebody's token. */
  own: boolean;
}

export interface QueueBoard {
  id: string;
  doctor: string;
  nowServing: { label: string; calledAt: number } | null;
  next: string[];
  waiting: number;
  /** Expected wait of someone who takes a token now. */
  waitMs: number;
  skipped: string[];
  pausedUntil: number | null;
  closed: boolean;
}

/** The waiting room screen: every doctor of the clinic. */
export interface BoardView {
  clinic: string;
  code: string;
  queues: QueueBoard[];
  serverTime: number;
}

export function patientView(
  state: QueueState, predictions: Map<string, Prediction>, tokenId: string, clinic: PatientView['clinic'], deskSeenAt: number | null, now: number,
): PatientView | null {
  const token = state.tokens.get(tokenId);
  if (!token) return null;
  return {
    clinic,
    label: token.label, status: token.status, urgent: token.urgent, arrived: token.arrivedAt !== undefined,
    nowServing: state.current ? state.tokens.get(state.current)!.label : null,
    prediction: predictions.get(tokenId) ?? null,
    pausedUntil: state.pause?.until ?? null, closed: state.closed, deskSeenAt, serverTime: now, own: true,
  };
}

export function queueBoard(state: QueueState, queue: { id: string; doctor: string }, options: PredictOptions): QueueBoard {
  const current = state.current ? state.tokens.get(state.current)! : null;
  // The wait of a new patient is the prediction for one more place at the end of the line.
  const last = predict({ ...state, queue: [...state.queue, 'new'] }, { ...options, runs: 100 }).get('new')!;
  return {
    id: queue.id, doctor: queue.doctor,
    nowServing: current && { label: current.label, calledAt: current.calledAt! },
    next: state.queue.slice(0, 5).map((id) => state.tokens.get(id)!.label),
    waiting: state.queue.length,
    waitMs: Math.max(0, last.likely - options.now),
    skipped: [...state.tokens.values()].filter((t) => t.status === 'skipped').slice(-6).map((t) => t.label),
    pausedUntil: state.pause?.until ?? null, closed: state.closed,
  };
}
