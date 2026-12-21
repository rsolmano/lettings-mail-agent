import { and, asc, desc, eq, inArray, isNotNull } from "drizzle-orm";
import type { Message } from "../../contract/types.ts";
import type { UnderstoodItem } from "../cases/prompts/understand.ts";
import { withoutQuotedOriginal } from "../cases/quoted.ts";
import { waitingOn, type WaitingOn } from "../cases/waiting.ts";
import { serverNow } from "../clock.ts";
import type { CaseParties } from "../rules/decisions.ts";
import type { CaseControl, CaseKind, CaseStage, Urgency } from "../rules/vocabulary.ts";
import type { Store } from "../store/db.ts";
import { caseMessages, cases, events, messages, outbox } from "../store/schema.ts";
import { type CaseDue, caseDue } from "./due.ts";

export const STOPPING_EVENTS = ["case.handed_over", "case.taken_over"] as const;

export type CaseContext = CaseParties;

export interface Letter {
  type: "letter";
  direction: "inbound" | "outbound" | "pending";
  messageId: string | null;
  date: string | null;
  from: string;
  to: string;
  thread: number | null;
  label: string;
  text: string;
  arrivedSinceStop: boolean;
}

export interface HistoryLine {
  type: "history";
  important: boolean;
  date: string | null;
  text: string;
}

export type TimelineEntry = Letter | HistoryLine;

export interface Known {
  label: string;
  value: string;
}

export interface CaseView {
  serverTime: Date | null;
  estimatedTime: Date | null;
  id: number;
  title: string;
  kind: CaseKind;
  urgency: Urgency;
  urgencyWhy: string | null;
  stage: CaseStage;
  control: CaseControl;
  failed: boolean;
  handoverReason: string | null;
  requester: { name: string; email: string; role: string | null };
  propertyAddress: string | null;
  waitingOn: WaitingOn;
  stoppedAt: string | null;
  mailSinceStop: Letter[];
  known: Known[];
  contextMissing: boolean;
  timeline: TimelineEntry[];
  due: CaseDue;
}

type CaseRow = typeof cases.$inferSelect;
type EventRow = typeof events.$inferSelect;

export function caseView(store: Store, id: number, context: CaseContext | null, estimatedTime: Date | null = null): CaseView | null {
  const kase = store.db.select().from(cases).where(eq(cases.id, id)).get();
  if (!kase) return null;
  const stop = kase.control === "agent" ? undefined : latestStop(store, id);
  const timeline = timelineOf(store, kase, stop);
  return {
    serverTime: serverNow(store),
    estimatedTime,
    id: kase.id,
    title: kase.title,
    kind: kase.kind,
    urgency: kase.urgency,
    urgencyWhy: kase.urgencyWhy,
    stage: kase.stage,
    control: kase.control,
    failed: kase.work === "failed",
    handoverReason: kase.handoverReason,
    requester: { name: kase.requesterName ?? kase.requesterEmail, email: kase.requesterEmail, role: kase.requesterRole },
    propertyAddress: kase.propertyAddress,
    waitingOn: waitingOn(kase.stage, kase.control, kase.facts),
    stoppedAt: kase.control === "agent" ? null : (stop?.simAt ?? null),
    mailSinceStop: kase.control === "agent" ? [] : timeline.filter((entry): entry is Letter => entry.type === "letter" && entry.arrivedSinceStop),
    known: known(kase, context),
    contextMissing: context === null,
    timeline,
    due: caseDue(store, kase, context?.landlord?.name ?? null),
  };
}

export function latestStop(store: Store, caseId: number): EventRow | undefined {
  return store.db
    .select()
    .from(events)
    .where(and(eq(events.caseId, caseId), inArray(events.type, [...STOPPING_EVENTS])))
    .orderBy(desc(events.id))
    .get();
}

export function inboundSince(store: Store, caseId: number, at: string): number {
  return store.db
    .select({ storedAt: messages.storedAt })
    .from(caseMessages)
    .innerJoin(messages, eq(messages.id, caseMessages.messageId))
    .where(and(eq(caseMessages.caseId, caseId), eq(messages.direction, "inbound")))
    .all()
    .filter((row) => row.storedAt > at).length;
}

function known(kase: CaseRow, context: CaseContext | null): Known[] {
  const { facts } = kase;
  const lines: [string, string | null | undefined][] = [
    ["Kind", `${kase.kind.replaceAll("_", " ")}${kase.trade ? ` · ${kase.trade}` : ""}`],
    ["What is wrong", facts.description],
    ["What exactly", facts.specifics],
    ["Access", facts.access],
    ["Landlord", context?.landlord ? `${context.landlord.name}${context.limit !== null ? ` · may spend up to £${context.limit} without asking` : ""}` : null],
    ["Contractors", context && kase.trade ? context.contractors.map((contractor) => contractor.name).join(", ") || "none on record" : null],
    ["Contractor asked", facts.contractor?.name],
    ["Quote", facts.quote ? `£${facts.quote.amount}${facts.quote.slot ? ` · ${facts.quote.slot}` : ""}` : null],
    ["Approved", facts.approval ? `£${facts.approval.amount} in writing` : null],
    ["Open question", facts.clarification ? `${facts.clarification.question} (asked of the ${facts.clarification.askedOf ?? "contractor"})` : null],
    ["Booked", facts.booking ? (facts.booking.slot ?? "yes") : null],
  ];
  return lines.flatMap(([label, value]) => (value ? [{ label, value }] : []));
}

function timelineOf(store: Store, kase: CaseRow, stop: EventRow | undefined): TimelineEntry[] {
  const mail = store.db
    .select({ raw: messages.raw, storedAt: messages.storedAt, direction: messages.direction, event: caseMessages.event })
    .from(caseMessages)
    .innerJoin(messages, eq(messages.id, caseMessages.messageId))
    .where(eq(caseMessages.caseId, kase.id))
    .all();
  const purposes = new Map(
    store.db
      .select({ messageId: outbox.messageId, purpose: outbox.purpose })
      .from(outbox)
      .where(and(eq(outbox.caseId, kase.id), isNotNull(outbox.messageId)))
      .all()
      .map((row) => [row.messageId!, row.purpose]),
  );
  const unsent = store.db.select().from(outbox).where(eq(outbox.caseId, kase.id)).orderBy(asc(outbox.id)).all().filter((row) => row.status !== "sent");
  const history = store.db.select().from(events).where(eq(events.caseId, kase.id)).orderBy(asc(events.id)).all();

  const threads = new Map<string, number>();
  const threadOf = (raw: Message) => {
    if (!threads.has(raw.thread_id)) threads.set(raw.thread_id, threads.size + 1);
    return threads.get(raw.thread_id)!;
  };
  const sorted = [...mail].sort((a, b) => Date.parse(a.raw.date) - Date.parse(b.raw.date));
  for (const { raw } of sorted) threadOf(raw);

  const entries: { at: string; entry: TimelineEntry }[] = [
    ...mail.map(({ raw, storedAt, direction, event }) => ({
      at: storedAt,
      entry: {
        type: "letter" as const,
        direction,
        messageId: raw.id,
        date: raw.date,
        from: raw.from.name ?? raw.from.email,
        to: raw.to.map((to) => to.name ?? to.email).join(", "),
        thread: threadOf(raw),
        label: direction === "outbound" ? label(purposes.get(raw.id) ?? "sent") : label(event),
        text: withoutQuotedOriginal(raw.text),
        arrivedSinceStop: direction === "inbound" && !!stop && storedAt > stop.at,
      },
    })),
    ...unsent.map((row) => ({
      at: row.queuedAt,
      entry: {
        type: "letter" as const,
        direction: "pending" as const,
        messageId: null,
        date: row.simQueuedAt,
        from: "agency",
        to: row.toName ?? row.toEmail,
        thread: null,
        label: `${label(row.purpose)} · ${row.status === "failed" ? `not sent: ${row.error ?? "refused"}` : row.status}`,
        text: row.text,
        arrivedSinceStop: false,
      },
    })),
    ...history.flatMap((row) => {
      const text = describe(row);
      const important = ["case.handed_over", "case.taken_over", "case.failed", "case.step_failed", "mail.send_failed", "guard.blocked", "operator.refused"].includes(row.type);
      return text ? [{ at: row.at, entry: { type: "history" as const, date: row.simAt, text, important } }] : [];
    }),
  ];
  return entries.sort((a, b) => a.at.localeCompare(b.at)).map(({ entry }) => entry);
}

function describe(row: EventRow): string | null {
  const data = (row.data ?? {}) as Record<string, unknown>;
  const why = row.why ?? "";
  switch (row.type) {
    case "case.opened":
      return `opened as ${String(data.kind ?? "").replaceAll("_", " ")}${data.trade ? ` (${data.trade})` : ""}: ${why}`;
    case "urgency.set":
      return `urgency ${data.from ? `${data.from} → ` : "set to "}${data.to}${data.by === "operator" ? " by the operator" : `: ${why}`}`;
    case "case.step": {
      const emails = (data.emails as { purpose: string; to: string }[] | undefined) ?? [];
      const planned = emails.map((email) => `${label(email.purpose)} to ${email.to}`).join(", ");
      return `${why || "Case updated"}${planned ? `. Queued: ${planned}` : ""}`;
    }
    case "case.handed_over":
      return `handed to a person: ${why}`;
    case "guard.blocked":
      return `a rule stopped an email: ${why}`;
    case "mail.send_failed":
      return `could not send ${label(String(data.purpose ?? ""))} to ${data.to}: ${why}`;
    case "case.closed":
      return why ? `closed: ${why}` : "closed";
    case "case.reopened":
      return "reopened";
    case "case.mail_while_with_a_person":
      return "mail added while with an operator. No reply sent.";
    case "case.step_failed":
    case "case.failed":
      return `the agent could not move it (attempt ${data.attempts}): ${why}`;
    case "case.returned":
      return `returned to the agent as “${label(String(data.action ?? ""))}”: ${why}`;
    case "case.taken_over":
      return "taken over by the operator";
    case "operator.refused":
      return `the operator's email to ${data.to} was refused: ${why}`;
    default:
      return null;
  }
}

export function label(code: string): string {
  if (code === "ack_emergency") return "emergency acknowledgement";
  if (code === "ack_handover") return "hand-over acknowledgement";
  if (code === "ask_quote") return "quote request";
  return code.replaceAll("_", " ");
}

export interface HeldCandidate {
  id: number;
  title: string;
  who: string;
  stage: CaseStage;
  urgency: Urgency;
  quote: number | null;
  latest: { date: string; route: string; text: string } | null;
}

function latestEmail(store: Store, caseId: number): HeldCandidate["latest"] {
  const row = store.db
    .select({ raw: messages.raw, direction: messages.direction })
    .from(caseMessages)
    .innerJoin(messages, eq(caseMessages.messageId, messages.id))
    .where(eq(caseMessages.caseId, caseId))
    .orderBy(desc(messages.date), desc(messages.storedAt))
    .limit(1)
    .get();
  if (!row) return null;
  const { raw, direction } = row;
  const route = direction === "outbound" ? `To ${raw.to.map((to) => to.name ?? to.email).join(", ")}` : `From ${raw.from.name ?? raw.from.email}`;
  return { date: raw.date, route, text: withoutQuotedOriginal(raw.text) };
}

export interface HeldMailView {
  serverTime: Date | null;
  messageId: string;
  status: string;
  date: string;
  from: string;
  fromEmail: string;
  to: string;
  subject: string;
  text: string;
  why: string | null;
  candidates: HeldCandidate[];
}

export function heldMailView(store: Store, messageId: string): HeldMailView | null {
  const row = store.db.select().from(messages).where(eq(messages.id, messageId)).get();
  if (!row) return null;
  const unsure = store.db
    .select()
    .from(events)
    .where(and(eq(events.messageId, messageId), eq(events.type, "mail.unsure")))
    .orderBy(desc(events.id))
    .get();
  const data = (unsure?.data ?? {}) as { understanding?: { items?: UnderstoodItem[] }; candidates?: number[] };
  const items = data.understanding?.items ?? [];
  const ids = [...new Set([...(data.candidates ?? []), ...items.flatMap((item) => (item.case_id !== null ? [item.case_id] : []))])];
  const candidates =
    ids.length === 0
      ? []
      : store.db
          .select()
          .from(cases)
          .where(inArray(cases.id, ids))
          .orderBy(asc(cases.id))
          .all()
          .map((kase) => ({
            id: kase.id,
            title: kase.title,
            who: kase.requesterName ?? kase.requesterEmail,
            stage: kase.stage,
            urgency: kase.urgency,
            quote: kase.facts.quote?.amount ?? null,
            latest: latestEmail(store, kase.id),
          }));
  const raw = row.raw;
  return {
    serverTime: serverNow(store),
    messageId,
    status: row.status,
    date: raw.date,
    from: raw.from.name ?? raw.from.email,
    fromEmail: raw.from.email,
    to: raw.to.map((to) => to.name ?? to.email).join(", "),
    subject: raw.subject,
    text: raw.text,
    why: unsure?.why ?? null,
    candidates,
  };
}
