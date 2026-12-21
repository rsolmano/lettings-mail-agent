import { and, asc, desc, eq, inArray } from "drizzle-orm";
import type { ContactBook } from "../cases/contacts.ts";
import { waitingOn, type WaitingOn } from "../cases/waiting.ts";
import { inboundSince, latestStop } from "./case-view.ts";
import { type CaseDue, caseDue, compareDue } from "./due.ts";
import { serverNow } from "../clock.ts";
import { approvalLimit } from "../rules/approval.ts";
import { URGENCIES, type CaseControl, type CaseStage, type EmailPurpose, type Urgency } from "../rules/vocabulary.ts";
import type { Store } from "../store/db.ts";
import { caseMessages, cases, events, messages, outbox } from "../store/schema.ts";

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
  request: { name: string; sentAt: string | null } | null;
  quote: number | null;
  limit: number | null;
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

export async function cabinetView(store: Store, contacts: Pick<ContactBook, "landlordOf">, estimatedTime: Date | null = null): Promise<CabinetView> {
  const stored = store.db.select().from(cases).orderBy(asc(cases.openedAt)).all();
  const rows = stored.map((row) => caseRow(store, row));
  const byUrgency = (a: CaseRow, b: CaseRow) => URGENCIES.indexOf(a.urgency) - URGENCIES.indexOf(b.urgency) || compareDue(a.due, b.due);
  const view = {
    serverTime: serverNow(store),
    estimatedTime,
    casesForYou: rows.filter((row) => row.control !== "agent").sort(byUrgency),
    unsureMail: mailWithStatus(store, "awaiting_operator", "mail.unsure"),
    failedMail: mailWithStatus(store, "failed", "mail.failed"),
    working: rows.filter((row) => row.control === "agent" && row.stage !== "closed").sort(byUrgency),
    closed: rows.filter((row) => row.control === "agent" && row.stage === "closed"),
    notACase: mailWithEvent(store, "mail.no_case"),
  };
  await Promise.all(rows.map(async (row, index) => {
    const property = stored[index]!.propertyId;
    if (!property || row.stage !== "need_approval" || row.control !== "agent") return;
    const owner = await contacts.landlordOf(property).catch(() => null);
    row.limit = approvalLimit(owner?.property);
  }));
  return view;
}

const requests: Partial<Record<CaseStage, EmailPurpose[]>> = {
  need_details: ["ask_details"],
  need_quote: ["ask_quote", "pass_on_answer"],
  need_approval: ["ask_approval"],
  need_clarification: ["ask_clarification"],
  need_booking: ["go_ahead", "pass_on_answer"],
  need_landlord_answer: ["ask_permission"],
};

function currentRequest(store: Store, row: typeof cases.$inferSelect, party: WaitingOn): CaseRow["request"] {
  const purposes = requests[row.stage];
  if (row.control !== "agent" || !purposes) return null;
  const request = store.db
    .select({ name: outbox.toName, email: outbox.toEmail, date: messages.date, status: outbox.status })
    .from(outbox)
    .leftJoin(messages, eq(outbox.messageId, messages.id))
    .where(and(eq(outbox.caseId, row.id), eq(outbox.toRole, party), eq(outbox.reminder, false), inArray(outbox.purpose, purposes)))
    .orderBy(desc(outbox.id)).limit(1).get();
  if (!request) return null;
  return { name: request.name ?? request.email, sentAt: request.status === "sent" ? request.date : null };
}

function caseRow(store: Store, row: typeof cases.$inferSelect): CaseRow {
  const party = waitingOn(row.stage, row.control, row.facts);
  const request = currentRequest(store, row, party);
  const stop = row.control === "agent" ? undefined : latestStop(store, row.id);
  const mail = store.db
    .select({ raw: messages.raw })
    .from(caseMessages)
    .innerJoin(messages, eq(messages.id, caseMessages.messageId))
    .where(eq(caseMessages.caseId, row.id))
    .orderBy(asc(messages.date))
    .all()
    .map(({ raw }) => ({
      date: raw.date,
      from: raw.direction === "outbound" ? `to ${raw.to.map((to) => to.name ?? to.email).join(", ")}` : raw.from.name ?? raw.from.email,
      subject: raw.subject,
      threadId: raw.thread_id,
    }));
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
    waitingOn: party,
    request,
    due: caseDue(store, row, party === "landlord" ? request?.name : null),
    quote: row.facts.quote?.amount ?? null,
    limit: null,
    stoppedAt: stop?.simAt ?? null,
    mailSinceStop: stop ? inboundSince(store, row.id, stop.at) : 0,
    mail,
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
