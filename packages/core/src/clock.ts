/**
 * Hybrid logical clock.
 *
 * Wall clocks on two phones disagree, so sorting by time alone can put "token 13 called"
 * before "token 13 issued". An HLC stays close to real time but never goes backwards and
 * always moves past anything this device has already seen, so cause sorts before effect.
 *
 * Encoded as fixed-width text, so comparing two clocks is a plain string comparison.
 */
export class HybridClock {
  private ms = 0;
  private counter = 0;

  constructor(private readonly device: string) {}

  tick(now: number): string {
    const wall = Math.floor(now);
    if (wall > this.ms) {
      this.ms = wall;
      this.counter = 0;
    } else {
      this.counter += 1;
    }
    return encode(this.ms, this.counter, this.device);
  }

  /** Call for every event read from storage or the network, before the next tick. */
  observe(hlc: string): void {
    const seen = decode(hlc);
    if (seen.ms > this.ms) {
      this.ms = seen.ms;
      this.counter = seen.counter;
    } else if (seen.ms === this.ms) {
      this.counter = Math.max(this.counter, seen.counter);
    }
  }
}

function encode(ms: number, counter: number, device: string): string {
  return `${ms.toString().padStart(15, '0')}.${counter.toString().padStart(6, '0')}.${device}`;
}

function decode(hlc: string): { ms: number; counter: number } {
  const [ms, counter] = hlc.split('.');
  return { ms: Number(ms), counter: Number(counter) };
}

export const HLC_PATTERN = /^\d{15}\.\d{6}\.[\w-]{1,64}$/;

/** A clinic evening can run past midnight, so the queue's day changes at 4 AM. */
const ROLLOVER_HOURS = 4;

export function clinicDay(at: number, timeZone = 'Asia/Kolkata'): string {
  const shifted = new Date(at - ROLLOVER_HOURS * 3_600_000);
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(shifted);
}

/** Derived, never handed out, so an offline desk can open a new day by itself. */
export const sessionId = (clinicId: string, day: string): string => `${clinicId}:${day}`;
