import { eq } from "drizzle-orm";
import { type CaseLetter, currentWait, nextDue, repliesOwed, type Wait, windowHours } from "../cases/timers.ts";
import type { Store } from "../store/db.ts";
import { caseMessages, type cases, messages } from "../store/schema.ts";

export type CaseDue = ReturnType<typeof caseDue>;

type CaseRow = typeof cases.$inferSelect;

export function caseDue(store: Store, kase: CaseRow, landlordName: string | null = null) {
  const mail = store.db
    .select({ raw: messages.raw, direction: messages.direction, asks: caseMessages.asks })
    .from(caseMessages)
    .innerJoin(messages, eq(messages.id, caseMessages.messageId))
    .where(eq(caseMessages.caseId, kase.id))
    .all();
  const names = new Map(mail.map(({ raw }) => [raw.id, raw.from.name ?? raw.from.email]));
  const letters: CaseLetter[] = mail.map(({ raw, direction, asks }) => ({
    id: raw.id,
    direction,
    from: raw.from.email,
    to: raw.to.map((to) => to.email),
    date: raw.date,
    asks,
  }));
  const owed = repliesOwed(letters, kase.urgency).map((reply) => ({ ...reply, name: names.get(reply.messageId) ?? reply.from }));
  const found = currentWait(kase);
  const wait = found ? { ...found, name: awaitedName(kase, found.party, landlordName) } : null;
  const next = nextDue(owed, wait);
  const who = !next ? "" : next.kind === "reply" ? (owed.find((reply) => reply.from === next.who)?.name ?? next.who) : wait!.name;
  return {
    wait: wait && {
      ...wait,
      since: wait.since.toISOString(),
      remindAt: wait.remindAt?.toISOString() ?? null,
      handOverAt: wait.handOverAt.toISOString(),
      remindedAt: wait.remindedAt?.toISOString() ?? null,
    },
    owed: owed.map((reply) => ({ ...reply, date: reply.date.toISOString(), dueAt: reply.dueAt.toISOString() })),
    next: next && { ...next, who, at: next.at.toISOString() },
    windowHours: windowHours(kase.urgency),
  };
}

export function compareDue(a: CaseDue, b: CaseDue): number {
  if (!a.next || !b.next) return (a.next ? 0 : 1) - (b.next ? 0 : 1);
  return a.next.at.localeCompare(b.next.at);
}

function awaitedName(kase: CaseRow, party: Wait["party"], landlordName: string | null): string {
  if (party === "requester") return kase.requesterName ?? kase.requesterEmail;
  if (party === "contractor") return kase.facts.contractor?.name ?? "the contractor";
  return landlordName ?? "the landlord";
}
