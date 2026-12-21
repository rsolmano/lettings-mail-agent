import { and, eq, ne } from "drizzle-orm";
import type { Store } from "../store/db.ts";
import { caseMessages, type cases, messages } from "../store/schema.ts";

export function latestMailWith(store: Store, caseId: number, email: string): string | null {
  const address = email.toLowerCase();
  const involving = store.db
    .select({ raw: messages.raw })
    .from(caseMessages)
    .innerJoin(messages, eq(messages.id, caseMessages.messageId))
    .where(and(eq(caseMessages.caseId, caseId), ne(caseMessages.event, "no_reply_needed")))
    .all()
    .map(({ raw }) => raw)
    .filter(
      (raw) => raw.from.email.toLowerCase() === address || raw.to.some((to) => to.email.toLowerCase() === address),
    )
    .sort((a, b) => Date.parse(a.date) - Date.parse(b.date));
  return involving.at(-1)?.id ?? null;
}

export function newThreadSubject(kase: Pick<typeof cases.$inferSelect, "title" | "propertyAddress">, confirmed: boolean): string {
  if (!confirmed) return "Your email";
  return kase.propertyAddress ? `${kase.title} — ${kase.propertyAddress}` : kase.title;
}
