import { and, asc, desc, eq, inArray } from "drizzle-orm";
import { waitingOn, type WaitingOn } from "../cases/waiting.ts";
import { inboundSince, latestStop } from "./case-view.ts";
import { type CaseDue, caseDue, compareDue } from "./due.ts";
import { serverNow } from "../clock.ts";
import { URGENCIES, type CaseControl, type CaseStage, type Urgency } from "../rules/vocabulary.ts";
import type { Store } from "../store/db.ts";
import { caseMessages, cases, events, messages } from "../store/schema.ts";

export interface CaseMail {
  date: string;
  from: string;
  subject: string;
  threadId: string;
}

export interface CaseRow {
  id: number;
  title: string;
  urgency: Urgency;
  urgencyWhy: string | null;
  stage: CaseStage;
  control: CaseControl;
  handoverReason: string | null;
  failed: boolean;
  who: string;
  role: string | null;
  waitingOn: WaitingOn;
  stoppedAt: string | null;
  mailSinceStop: number;
  mail: CaseMail[];
  due: CaseDue;
}

export interface MailRow {
  messageId: string;
  date: string;
  from: string;
  subject: string;
  why: string | null;
}

export interface CabinetView {
  serverTime: Date | null;
  estimatedTime: Date | null;
  casesForYou: CaseRow[];
  unsureMail: MailRow[];
  failedMail: MailRow[];
  working: CaseRow[];
  closed: CaseRow[];
  notACase: MailRow[];
}

export function cabinetView(store: Store, estimatedTime: Date | null = null): CabinetView {
  const rows = store.db.select().from(cases).orderBy(asc(cases.openedAt)).all().map((row) => caseRow(store, row));
  const byUrgency = (a: CaseRow, b: CaseRow) => URGENCIES.indexOf(a.urgency) - URGENCIES.indexOf(b.urgency) || compareDue(a.due, b.due);
  return {
    serverTime: serverNow(store),
    estimatedTime,
    casesForYou: rows.filter((row) => row.control !== "agent").sort(byUrgency),
    unsureMail: mailWithStatus(store, "awaiting_operator", "mail.unsure"),
    failedMail: mailWithStatus(store, "failed", "mail.failed"),
    working: rows.filter((row) => row.control === "agent" && row.stage !== "closed").sort(byUrgency),
    closed: rows.filter((row) => row.control === "agent" && row.stage === "closed"),
    notACase: mailWithEvent(store, "mail.no_case"),
  };
}

function caseRow(store: Store, row: typeof cases.$inferSelect): CaseRow {
  const stop = row.control === "agent" ? undefined : latestStop(store, row.id);
  const mail = store.db
    .select({ raw: messages.raw })
    .from(caseMessages)
    .innerJoin(messages, eq(messages.id, caseMessages.messageId))
    .where(eq(caseMessages.caseId, row.id))
    .orderBy(asc(messages.date))
    .all()
    .map(({ raw }) => ({ date: raw.date, from: raw.from.name ?? raw.from.email, subject: raw.subject, threadId: raw.thread_id }));
  return {
    id: row.id,
    title: row.title,
    urgency: row.urgency,
    urgencyWhy: row.urgencyWhy,
    stage: row.stage,
    control: row.control,
    handoverReason: row.handoverReason,
    failed: row.work === "failed",
    who: row.requesterName ?? row.requesterEmail,
    role: row.requesterRole,
    waitingOn: waitingOn(row.stage, row.control, row.facts),
    stoppedAt: stop?.simAt ?? null,
    mailSinceStop: stop ? inboundSince(store, row.id, stop.at) : 0,
    mail,
    due: caseDue(store, row),
  };
}

function mailWithStatus(store: Store, status: "awaiting_operator" | "failed", eventType: string): MailRow[] {
  const held = store.db.select().from(messages).where(eq(messages.status, status)).orderBy(asc(messages.date)).all();
  return held.map((row) => ({ ...mailRow(row.raw), why: latestWhy(store, row.id, eventType) }));
}

function mailWithEvent(store: Store, eventType: string): MailRow[] {
  const listed = store.db
    .select({ messageId: events.messageId, why: events.why })
    .from(events)
    .where(eq(events.type, eventType))
    .orderBy(asc(events.id))
    .all();
  const ids = listed.flatMap((entry) => (entry.messageId ? [entry.messageId] : []));
  if (ids.length === 0) return [];
  const raws = new Map(
    store.db
      .select({ id: messages.id, raw: messages.raw })
      .from(messages)
      .where(inArray(messages.id, ids))
      .all()
      .map((row) => [row.id, row.raw]),
  );
  return listed.flatMap((entry) => {
    const raw = entry.messageId ? raws.get(entry.messageId) : undefined;
    return raw ? [{ ...mailRow(raw), why: entry.why }] : [];
  });
}

function mailRow(raw: typeof messages.$inferSelect.raw): Omit<MailRow, "why"> {
  return { messageId: raw.id, date: raw.date, from: raw.from.name ?? raw.from.email, subject: raw.subject };
}

function latestWhy(store: Store, messageId: string, eventType: string): string | null {
  const entry = store.db
    .select({ why: events.why })
    .from(events)
    .where(and(eq(events.messageId, messageId), eq(events.type, eventType)))
    .orderBy(desc(events.id))
    .get();
  return entry?.why ?? null;
}
