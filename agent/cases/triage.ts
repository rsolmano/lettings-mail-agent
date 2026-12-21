import { asc, eq, sql } from "drizzle-orm";
import type { Contact, Message } from "../../contract/types.ts";
import { serverNow } from "../clock.ts";
import type { Llm } from "../llm/llm.ts";
import { SYNC_INTERVAL_MS } from "../mail/sync.ts";
import { POLICY } from "../rules/policy.ts";
import { nextUrgency } from "../rules/urgency.ts";
import type { Store } from "../store/db.ts";
import { stamped } from "../store/history.ts";
import { caseMessages, cases, events, type MessageStatus, messages } from "../store/schema.ts";
import { type Assessment, assess } from "./assess.ts";
import { type CandidateCase, candidateById, candidateCases } from "./candidates.ts";
import type { ContactBook } from "./contacts.ts";
import type { StaffAnswer, Understanding, UnderstoodItem } from "./prompts/understand.ts";
import { withoutQuotedOriginal } from "./quoted.ts";
import { understand } from "./understand.ts";

export const UNDERSTAND_ATTEMPTS = 3;
export const NEW_CASE = "new";

export function staffAnswerOf(operatorCase: string | null): StaffAnswer | null {
  if (operatorCase === null) return null;
  if (operatorCase === NEW_CASE) return NEW_CASE;
  const caseId = Number(operatorCase);
  return Number.isInteger(caseId) ? { caseId } : null;
}
export const RETRY_AFTER_MS = 5_000;
export const SENDERS_AT_ONCE = POLICY.sendersAtOnce;

type StoredMessage = typeof messages.$inferSelect;

export class Triage {
  private readonly busySenders = new Set<string>();
  private readonly running = new Set<Promise<void>>();
  private readonly retryAt = new Map<string, number>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private stopped = false;

  constructor(
    private readonly contacts: ContactBook,
    private readonly llm: Llm,
    private readonly store: Store,
    private readonly retryAfterMs = RETRY_AFTER_MS,
    private readonly onCasesChanged: () => void = () => {},
  ) {}

  start(intervalMs = SYNC_INTERVAL_MS): void {
    this.store.db.update(messages).set({ status: "new" }).where(eq(messages.status, "processing")).run();
    this.timer = setInterval(() => this.trigger(), intervalMs);
    this.trigger();
  }

  trigger(): void {
    if (this.stopped) return;
    try {
      this.takeUpWaitingMail();
    } catch (error) {
      console.error(`cases: could not look for new mail, will retry: ${error instanceof Error ? error.message : error}`);
    }
  }

  private takeUpWaitingMail(): void {
    const passedOver = new Set(this.busySenders);
    for (const row of this.waitingMail()) {
      if (this.busySenders.size >= SENDERS_AT_ONCE) return;
      const sender = row.fromEmail.toLowerCase();
      if (passedOver.has(sender)) continue;
      passedOver.add(sender);
      if ((this.retryAt.get(row.id) ?? 0) > Date.now()) continue;
      this.busySenders.add(sender);
      const work: Promise<void> = this.handle(row)
        .catch((error) => console.error(`cases: could not record what happened to ${row.id}: ${error instanceof Error ? error.message : error}`))
        .finally(() => {
        this.busySenders.delete(sender);
        this.running.delete(work);
        this.trigger();
      });
      this.running.add(work);
    }
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    while (this.running.size > 0) await Promise.all(this.running);
  }

  private waitingMail(): StoredMessage[] {
    return this.store.db
      .select()
      .from(messages)
      .where(sql`${messages.status} = 'new' AND ${messages.direction} = 'inbound'`)
      .orderBy(asc(messages.date), asc(messages.storedAt))
      .all();
  }

  private async handle(row: StoredMessage): Promise<void> {
    this.setStatus(row.id, "processing");
    const message = row.raw;
    try {
      const sender = await this.contacts.whoIs(message.from.email);
      const staffAnswer = staffAnswerOf(row.operatorCase);
      const candidates = staffAnswer
        ? this.staffCandidates(staffAnswer, message)
        : candidateCases(this.store, {
            email: message.from.email,
            threadId: message.thread_id,
            replyTo: message.in_reply_to,
            propertyIds: sender?.properties.map((property) => property.id) ?? [],
            now: serverNow(this.store),
          });
      const understanding = await understand(this.llm, { message, sender, candidates, trades: await this.contacts.trades(), staffAnswer });
      if (this.stopped) return;
      if (understanding.items.some((item) => !item.sure)) return this.hold(message, understanding, candidates);
      if (understanding.items.length === 0) return this.noCase(message, understanding.not_a_case ?? "");
      const assessments = await this.assessEach(message, understanding.items, candidates);
      this.attach(message, sender, understanding.items, assessments);
      this.retryAt.delete(row.id);
      this.onCasesChanged();
    } catch (error) {
      this.notUnderstood(row, error);
    }
  }

  private assessEach(message: Message, items: UnderstoodItem[], candidates: CandidateCase[]) {
    const text = withoutQuotedOriginal(message.text);
    return Promise.all(
      items.map((item) => {
        if (item.event === "no_reply_needed") return null;
        const existing = candidates.find((candidate) => candidate.id === item.case_id);
        return assess(this.llm, {
          messageId: message.id,
          caseId: existing?.id,
          caseTitle: existing?.title ?? item.title,
          text,
        });
      }),
    );
  }

  private attach(message: Message, sender: Contact | null, items: UnderstoodItem[], assessments: (Assessment | null)[]) {
    const entry = stamped(this.store);
    this.store.db.transaction((tx) => {
      items.forEach((item, index) => {
        const assessment = assessments[index] ?? null;
        let caseId = item.case_id;
        if (caseId === null) {
          if (!assessment) throw new Error("a new case is always assessed");
          const property = sender?.properties.length === 1 ? sender.properties[0] : undefined;
          const [opened] = tx
            .insert(cases)
            .values({
              title: item.title ?? message.subject,
              kind: item.kind ?? "other",
              trade: item.trade,
              urgency: assessment.urgency,
              urgencyWhy: assessment.why,
              propertyId: property?.id ?? null,
              propertyAddress: property?.address ?? null,
              requesterEmail: message.from.email,
              requesterName: sender?.name ?? message.from.name ?? null,
              requesterRole: sender?.role ?? null,
              openedAt: message.date,
            })
            .returning({ id: cases.id })
            .all();
          caseId = opened!.id;
          tx.insert(events)
            .values(entry({ type: "case.opened", caseId, messageId: message.id, data: { kind: item.kind, trade: item.trade }, why: item.why }))
            .run();
          tx.insert(events)
            .values(entry({ type: "urgency.set", caseId, messageId: message.id, data: { to: assessment.urgency }, why: assessment.why }))
            .run();
          console.log(`cases: ${message.id} opened #${caseId} "${item.title}" (${item.kind}, ${assessment.urgency})`);
        } else {
          const current = tx.select({ urgency: cases.urgency }).from(cases).where(eq(cases.id, caseId)).get();
          const urgency = assessment && current ? nextUrgency(current.urgency, assessment.urgency) : current?.urgency;
          if (assessment && current && urgency && urgency !== current.urgency) {
            tx.update(cases).set({ urgency, urgencyWhy: assessment.why }).where(eq(cases.id, caseId)).run();
            tx.insert(events)
              .values(entry({ type: "urgency.set", caseId, messageId: message.id, data: { from: current.urgency, to: urgency }, why: assessment.why }))
              .run();
          }
          if (item.event !== "no_reply_needed") tx.update(cases).set({ work: "pending" }).where(eq(cases.id, caseId)).run();
          console.log(`cases: ${message.id} → #${caseId} ${item.event}`);
        }
        tx.insert(caseMessages)
          .values({
            caseId,
            messageId: message.id,
            event: item.event,
            details: item.details,
            asks: item.asks,
            assessment: assessment && { ...assessment },
            why: item.why,
          })
          .run();
        tx.insert(events)
          .values(entry({ type: "mail.attached", caseId, messageId: message.id, data: { event: item.event, asks: item.asks }, why: item.why }))
          .run();
      });
      tx.update(messages).set({ status: "done" }).where(eq(messages.id, message.id)).run();
    });
  }

  private staffCandidates(answer: StaffAnswer, message: Message): CandidateCase[] {
    if (answer === "new") return [];
    const chosen = candidateById(this.store, answer.caseId, message.in_reply_to);
    return chosen ? [chosen] : [];
  }

  private hold(message: Message, understanding: Understanding, candidates: CandidateCase[]): void {
    const entry = stamped(this.store);
    const why = understanding.items.map((item) => item.why).join(" ");
    this.store.db.transaction((tx) => {
      tx.update(messages).set({ status: "awaiting_operator" }).where(eq(messages.id, message.id)).run();
      tx.insert(events)
        .values(entry({ type: "mail.unsure", messageId: message.id, data: { understanding, candidates: candidates.map((candidate) => candidate.id) }, why }))
        .run();
    });
    console.log(`cases: ${message.id} held for the operator: same case or not?`);
  }

  private noCase(message: Message, reason: string): void {
    const entry = stamped(this.store);
    this.store.db.transaction((tx) => {
      tx.update(messages).set({ status: "done" }).where(eq(messages.id, message.id)).run();
      tx.insert(events).values(entry({ type: "mail.no_case", messageId: message.id, why: reason })).run();
    });
    console.log(`cases: ${message.id} is not a case: ${reason}`);
  }

  private notUnderstood(row: StoredMessage, error: unknown): void {
    if (this.stopped) return;
    const reason = error instanceof Error ? error.message : String(error);
    const attempts = row.attempts + 1;
    const status: MessageStatus = attempts >= UNDERSTAND_ATTEMPTS ? "failed" : "new";
    const entry = stamped(this.store);
    this.store.db.transaction((tx) => {
      tx.update(messages).set({ status, attempts }).where(eq(messages.id, row.id)).run();
      tx.insert(events)
        .values(entry({ type: status === "failed" ? "mail.failed" : "mail.not_understood", messageId: row.id, data: { attempts }, why: reason }))
        .run();
    });
    this.retryAt.set(row.id, Date.now() + this.retryAfterMs);
    console.error(`cases: could not understand ${row.id} (attempt ${attempts} of ${UNDERSTAND_ATTEMPTS}): ${reason}`);
  }

  private setStatus(id: string, status: MessageStatus): void {
    this.store.db.update(messages).set({ status }).where(eq(messages.id, id)).run();
  }
}
