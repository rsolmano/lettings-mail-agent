/**
 * Simulated time with a scheduler. Time only moves through `advanceTo` (manual, used by tests and
 * `advance`) or the real-time ticker started by `start()` at `speed` simulated ms per real ms.
 * Scheduled callbacks run in time order, and `now()` equals their due time while they run.
 */
interface Timer {
  at: number;
  seq: number;
  fn: () => void;
}

export class SimClock {
  private simMs: number;
  private timers: Timer[] = [];
  private seq = 0;
  private ticker: ReturnType<typeof setInterval> | null = null;
  private lastReal = 0;
  speed: number;

  constructor(startIso: string, speed = 60) {
    this.simMs = Date.parse(startIso);
    this.speed = speed;
  }

  now(): number {
    return this.simMs;
  }

  nowIso(): string {
    return new Date(this.simMs).toISOString();
  }

  get running(): boolean {
    return this.ticker !== null;
  }

  /** Schedules `fn` at simulated time `at` (ms); a time in the past runs on the next advance. */
  at(at: number, fn: () => void): void {
    this.timers.push({ at: Math.max(at, this.simMs), seq: this.seq++, fn });
    this.timers.sort((a, b) => a.at - b.at || a.seq - b.seq);
  }

  after(minutes: number, fn: () => void): void {
    this.at(this.simMs + minutes * 60_000, fn);
  }

  /** Runs every timer due up to `target`, in order, then sets the time to `target`. */
  advanceTo(target: number): void {
    for (;;) {
      const next = this.timers[0];
      if (!next || next.at > target) break;
      this.timers.shift();
      this.simMs = Math.max(this.simMs, next.at);
      try {
        next.fn();
      } catch (err) {
        console.error("[sim] scheduled callback failed:", err);
      }
    }
    this.simMs = Math.max(this.simMs, target);
  }

  advance(minutes: number): void {
    this.advanceTo(this.simMs + minutes * 60_000);
  }

  start(speed = this.speed, tickMs = 100): void {
    this.speed = speed;
    if (this.ticker) return;
    this.lastReal = performance.now();
    this.ticker = setInterval(() => {
      const real = performance.now();
      const delta = (real - this.lastReal) * this.speed;
      this.lastReal = real;
      this.advanceTo(this.simMs + delta);
    }, tickMs);
  }

  pause(): void {
    if (this.ticker) clearInterval(this.ticker);
    this.ticker = null;
  }

  pendingTimers(): number {
    return this.timers.length;
  }
}
