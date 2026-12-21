import type { Store } from "./store/db.ts";
import { messages } from "./store/schema.ts";

export function serverNow(store: Store): Date | null {
  let latest: number | null = null;
  for (const { date } of store.db.select({ date: messages.date }).from(messages).all()) {
    const time = Date.parse(date);
    if (Number.isNaN(time)) continue;
    if (latest === null || time > latest) latest = time;
  }
  return latest === null ? null : new Date(latest);
}

export const RATE_NEEDS_REAL_MS = 10_000;

export function estimatedNow(store: Store, realNow: Date): Date | null {
  const seen = store.db
    .select({ date: messages.date, storedAt: messages.storedAt, direction: messages.direction })
    .from(messages)
    .all()
    .flatMap(({ date, storedAt, direction }) => {
      const server = Date.parse(date);
      const real = Date.parse(storedAt);
      return Number.isNaN(server) || Number.isNaN(real) ? [] : [{ server, real, direction }];
    });
  const latest = seen.reduce<(typeof seen)[number] | null>((found, moment) => (!found || moment.server > found.server ? moment : found), null);
  const sent = seen.filter((moment) => moment.direction === "outbound").sort((a, b) => a.real - b.real);
  const first = sent[0];
  const last = sent.at(-1);
  if (!latest || !first || !last || last.real - first.real < RATE_NEEDS_REAL_MS) return null;
  const rate = (last.server - first.server) / (last.real - first.real);
  if (rate <= 0) return null;
  return new Date(latest.server + Math.max(0, realNow.getTime() - latest.real) * rate);
}
