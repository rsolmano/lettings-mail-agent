import { desc, eq, inArray, sql } from "drizzle-orm";
import type { Store } from "../store/db.ts";
import { caseMessages, cases, messages } from "../store/schema.ts";
import { withoutQuotedOriginal } from "./quoted.ts";

export const RECENTLY_CLOSED_HOURS = 24;
export const MAIL_SHOWN_PER_CANDIDATE = 3;

export interface CandidateMail {
  id: string;
  date: string;
  from: string;
  subject: string;
  text: string;
}

export type CandidateCase = typeof cases.$inferSelect & { mail: CandidateMail[] };

export interface CandidateQuery {
  email: string;
  threadId: string;
  replyTo: string | null;
  propertyIds: string[];
  now: Date | null;
}

export function candidateCases(store: Store, query: CandidateQuery): CandidateCase[] {
  const ids = new Set([...inThread(store, query.threadId), ...fromSender(store, query.email), ...onProperties(store, query.propertyIds)]);
  if (ids.size === 0) return [];
  return store.db
    .select()
    .from(cases)
    .where(inArray(cases.id, [...ids]))
    .orderBy(cases.id)
    .all()
    .filter((row) => stillRelevant(row, query.now))
    .map((row) => ({ ...row, mail: relevantMail(store, row.id, query.replyTo, row.facts.quote?.messageId) }));
}

export function candidateById(store: Store, id: number, replyTo: string | null): CandidateCase | null {
  const row = store.db.select().from(cases).where(eq(cases.id, id)).get();
  return row ? { ...row, mail: relevantMail(store, row.id, replyTo, row.facts.quote?.messageId) } : null;
}

function inThread(store: Store, threadId: string): number[] {
  return store.db
    .selectDistinct({ id: caseMessages.caseId })
    .from(caseMessages)
    .innerJoin(messages, eq(messages.id, caseMessages.messageId))
    .where(eq(messages.threadId, threadId))
    .all()
    .map((row) => row.id);
}

function fromSender(store: Store, email: string): number[] {
  const address = email.toLowerCase();
  const asRequester = store.db
    .select({ id: cases.id })
    .from(cases)
    .where(sql`lower(${cases.requesterEmail}) = ${address}`)
    .all();
  const asWriter = store.db
    .selectDistinct({ id: caseMessages.caseId })
    .from(caseMessages)
    .innerJoin(messages, eq(messages.id, caseMessages.messageId))
    .where(sql`lower(${messages.fromEmail}) = ${address}`)
    .all();
  return [...asRequester, ...asWriter].map((row) => row.id);
}

function onProperties(store: Store, propertyIds: string[]): number[] {
  if (propertyIds.length === 0) return [];
  return store.db
    .select({ id: cases.id })
    .from(cases)
    .where(inArray(cases.propertyId, propertyIds))
    .all()
    .map((row) => row.id);
}

function stillRelevant(row: typeof cases.$inferSelect, now: Date | null): boolean {
  if (row.stage !== "closed") return true;
  if (!row.closedAt || !now) return false;
  return now.getTime() - Date.parse(row.closedAt) <= RECENTLY_CLOSED_HOURS * 3_600_000;
}

function relevantMail(store: Store, caseId: number, replyTo: string | null, quoteId?: string): CandidateMail[] {
  return store.db
    .select({ raw: messages.raw })
    .from(caseMessages)
    .innerJoin(messages, eq(messages.id, caseMessages.messageId))
    .where(eq(caseMessages.caseId, caseId))
    .orderBy(desc(messages.date))
    .all()
    .filter(({ raw }, index) => index < MAIL_SHOWN_PER_CANDIDATE || raw.id === replyTo || raw.id === quoteId)
    .reverse()
    .map(({ raw }) => ({
      id: raw.id,
      date: raw.date,
      from: raw.from.name ? `${raw.from.name} <${raw.from.email}>` : raw.from.email,
      subject: raw.subject,
      text: withoutQuotedOriginal(raw.text),
    }));
}
