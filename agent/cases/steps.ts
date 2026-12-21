import { and, asc, desc, eq, inArray, isNotNull, isNull, ne } from "drizzle-orm";
import type { Role } from "../../contract/types.ts";
import { serverNow } from "../clock.ts";
import { SYNC_INTERVAL_MS } from "../mail/sync.ts";
import type { TopicVerdict } from "../rules/handover.ts";
import { POLICY } from "../rules/policy.ts";
import { type MailEvent, URGENCIES, type Urgency } from "../rules/vocabulary.ts";
import type { Store } from "../store/db.ts";
import { stamped } from "../store/history.ts";
import { caseMessages, cases, decisions, events, messages, outbox } from "../store/schema.ts";
import type { ContactBook } from "./contacts.ts";
import type { Party } from "./facts.ts";
import { decided, type FlowCase, type FlowContext, type FlowMail, type PlannedEmail, type Step, timed, transition } from "./flow.ts";
import { currentWait, dueTimer, type Timer, waitAfterStep } from "./timers.ts";
import { withoutQuotedOriginal } from "./quoted.ts";
import { latestMailWith, newThreadSubject } from "./threads.ts";
import { type OutgoingEmail, queueEmails } from "../outbox/outbox.ts";
import { blockedBecause } from "../rules/guards.ts";
import { isTemplate, type TemplatePurpose, templateText } from "../rules/templates.ts";
import type { Llm } from "../llm/llm.ts";
import type { CaseMailLine, WriteCase } from "./prompts/write.ts";
import { writeEmail } from "./write.ts";

export const STEP_ATTEMPTS = 3;
export const CASES_AT_ONCE = POLICY.casesAtOnce;
export const RETRY_AFTER_MS = 5_000;

type CaseRow = typeof cases.$inferSelect;

export interface TakenMail {
  mail: FlowMail;
  step: Step | null;
}

export interface TakenDecision {
  id: number;
  step: Step;
}

export interface TakenTimer {
  timer: Timer;
  step: Step;
}

export const HAND_OFFS = ["case.taken_over", "case.returned"] as const;

export function latestHandOff(db: Pick<Store["db"], "select">, caseId: number): number {
  const latest = db
    .select({ id: events.id })
    .from(events)
    .where(and(eq(events.caseId, caseId), inArray(events.type, [...HAND_OFFS])))
    .orderBy(desc(events.id))
    .get();
  return latest?.id ?? 0;
}

export interface CaseOutcome {
  kase: CaseRow;
  handOff: number;
  decided: TakenDecision[];
  taken: TakenMail[];
  timer?: TakenTimer;
  final: FlowCase;
  outgoing: OutgoingEmail[];
  blocked?: string;
}

export class CaseSteps {
  private readonly busy = new Set<number>();
  private readonly running = new Set<Promise<void>>();
  private readonly retryAt = new Map<number, number>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private stopped = false;

  constructor(
    private readonly contacts: ContactBook,
    private readonly llm: Llm,
    private readonly store: Store,
    private readonly retryAfterMs = RETRY_AFTER_MS,
    private readonly onQueued: () => void = () => {},
  ) {}

  start(intervalMs = SYNC_INTERVAL_MS): void {
    this.store.db.update(cases).set({ work: "pending" }).where(eq(cases.work, "processing")).run();
    this.timer = setInterval(() => this.trigger(), intervalMs);
    this.trigger();
  }

  trigger(): void {
    if (this.stopped) return;
    try {
      this.markCasesWithATimerDue();
      this.takeUpPendingCases();
    } catch (error) {
      console.error(`cases: could not look for cases to move, will retry: ${reason(error)}`);
    }
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    while (this.running.size > 0) await Promise.all(this.running);
  }

  private markCasesWithATimerDue(): void {
    const now = serverNow(this.store);
    if (!now) return;
    const waiting = this.store.db
      .select()
      .from(cases)
      .where(and(eq(cases.work, "idle"), eq(cases.control, "agent"), isNotNull(cases.waitingSince)))
      .all();
    for (const kase of waiting) {
      if (!dueTimer(currentWait(kase), now)) continue;
      this.store.db.update(cases).set({ work: "pending" }).where(and(eq(cases.id, kase.id), eq(cases.work, "idle"))).run();
    }
  }

  private takeUpPendingCases(): void {
    const pending = this.store.db
      .select({ id: cases.id, urgency: cases.urgency, openedAt: cases.openedAt })
      .from(cases)
      .where(eq(cases.work, "pending"))
      .all()
      .sort((a, b) => urgencyRank(a.urgency) - urgencyRank(b.urgency) || a.openedAt.localeCompare(b.openedAt));
    for (const { id } of pending) {
      if (this.busy.size >= CASES_AT_ONCE) return;
      if (this.busy.has(id) || (this.retryAt.get(id) ?? 0) > Date.now()) continue;
      this.busy.add(id);
      const work: Promise<void> = this.move(id)
        .catch((error) => console.error(`cases: could not record what happened to #${id}: ${reason(error)}`))
        .finally(() => {
          this.busy.delete(id);
          this.running.delete(work);
          this.trigger();
        });
      this.running.add(work);
    }
  }

  private async move(caseId: number): Promise<void> {
    const taken = this.store.db
      .update(cases)
      .set({ work: "processing" })
      .where(and(eq(cases.id, caseId), eq(cases.work, "pending")))
      .returning()
      .all();
    const kase = taken[0];
    if (!kase) return;
    try {
      const outcome = await this.outcomeOf(kase, latestHandOff(this.store.db, caseId));
      if (this.stopped) return;
      this.commit(outcome);
      this.retryAt.delete(caseId);
      if (outcome.outgoing.length > 0) this.onQueued();
    } catch (error) {
      if (error instanceof ControlChanged) return this.moveAgain(caseId);
      this.failed(kase, error);
    }
  }

  private async outcomeOf(kase: CaseRow, handOff: number): Promise<CaseOutcome> {
    const mail = this.unhandledMail(kase.id);
    const owner = await this.contacts.landlordOf(kase.propertyId);
    const contractors = (await this.contacts.contractorsFor(kase.trade)).map(party);
    let state = flowCaseOf(kase);
    const decidedSteps: TakenDecision[] = [];
    for (const decision of state.control === "agent" ? this.untakenDecisions(kase.id) : []) {
      const context: FlowContext = {
        limit: owner?.property.approval_limit.amount ?? null,
        landlord: owner ? party(owner.landlord) : null,
        contractors,
        senderRole: state.requester.role,
      };
      const step = decided(state, { action: decision.action, text: decision.text, about: this.latestInbound(kase.id) }, context);
      state = { ...state, stage: step.stage, control: step.control, facts: step.facts };
      decidedSteps.push({ id: decision.id, step });
    }
    const result: TakenMail[] = [];
    for (const entry of mail) {
      if (state.control !== "agent") {
        result.push({ mail: entry, step: null });
        continue;
      }
      const context: FlowContext = {
        limit: owner?.property.approval_limit.amount ?? null,
        landlord: owner ? party(owner.landlord) : null,
        contractors,
        senderRole: await this.roleOf(entry.from, state, owner?.landlord.email),
      };
      if (entry.event === "approval" && result.some(({ step }) => step?.emails.some((email) => email.purpose === "ask_approval"))) {
        entry.approvalRequest = undefined;
      }
      const step = transition(state, entry, context);
      state = { ...state, stage: step.stage, control: step.control, facts: step.facts };
      result.push({ mail: entry, step });
    }
    let timer: TakenTimer | undefined;
    const wait = currentWait(kase);
    const due = decidedSteps.length === 0 && mail.length === 0 ? dueTimer(wait, serverNow(this.store)) : null;
    if (wait && due) {
      const context: FlowContext = {
        limit: owner?.property.approval_limit.amount ?? null,
        landlord: owner ? party(owner.landlord) : null,
        contractors,
        senderRole: state.requester.role,
      };
      const step = timed(state, { timer: due, wait, about: this.latestInbound(kase.id) }, context);
      state = { ...state, stage: step.stage, control: step.control, facts: step.facts };
      timer = { timer: due, step };
    }
    const card: WriteCase = {
      id: kase.id,
      title: kase.title,
      kind: kase.kind,
      trade: kase.trade,
      stage: state.stage,
      urgency: kase.urgency,
      propertyAddress: kase.propertyAddress,
      requesterName: state.requester.name,
      facts: state.facts,
      limit: owner?.property.approval_limit.amount ?? null,
      landlordName: owner?.landlord.name ?? null,
    };
    return this.compose({ kase, handOff, decided: decidedSteps, taken: result, timer, final: state, outgoing: [] }, card);
  }

  private async compose(outcome: CaseOutcome, card: WriteCase): Promise<CaseOutcome> {
    const { kase, final } = outcome;
    const steps = stepsOf(outcome);
    const planned = steps.flatMap((step) => (step && step.control === final.control ? step.emails : []));
    if (planned.length === 0) return outcome;
    const mail = this.caseMail(kase.id);
    const texts = await Promise.all(
      planned.map((email) =>
        isTemplate(email.purpose) ? templateText(email.purpose, email.to.name) : writeEmail(this.llm, card, email, mail),
      ),
    );
    const blocked = planned
      .map((email, index) => ({ email, why: blockedBecause({ email, text: texts[index]!, facts: final.facts, limit: card.limit }) }))
      .find(({ why }) => why !== null);
    if (!blocked) {
      return { ...outcome, outgoing: planned.map((email, index) => this.outgoing(kase, email, texts[index]!)) };
    }
    const handover = `the agent tried to send the ${blocked.email.purpose.replaceAll("_", " ")} email to ${blocked.email.to.email}, and a rule stopped it: ${blocked.why}`;
    const requester = final.requester;
    const acknowledgement: PlannedEmail = {
      to: { email: requester.email, name: requester.name, role: "requester", confirmed: requester.role !== null },
      purpose: requester.role !== null ? "ack_handover" : "ack_unknown_sender",
      about: planned.at(-1)!.about,
    };
    return {
      ...outcome,
      final: { ...final, stage: kase.stage, facts: kase.facts, control: "handed_over" },
      blocked: handover,
      outgoing: [this.outgoing(kase, acknowledgement, templateText(acknowledgement.purpose as TemplatePurpose, requester.name))],
    };
  }

  private caseMail(caseId: number): CaseMailLine[] {
    return this.store.db
      .select({ raw: messages.raw })
      .from(caseMessages)
      .innerJoin(messages, eq(messages.id, caseMessages.messageId))
      .where(eq(caseMessages.caseId, caseId))
      .orderBy(asc(messages.date))
      .all()
      .map(({ raw }) => ({
        date: raw.date,
        from: raw.from.name ? `${raw.from.name} <${raw.from.email}>` : raw.from.email,
        to: raw.to.map((to) => to.email).join(", "),
        text: withoutQuotedOriginal(raw.text),
      }));
  }

  private outgoing(kase: CaseRow, email: PlannedEmail, text: string): OutgoingEmail {
    const inReplyTo = latestMailWith(this.store, kase.id, email.to.email);
    return {
      caseId: kase.id,
      toEmail: email.to.email,
      toName: email.to.name,
      toRole: email.to.role,
      purpose: email.purpose,
      reminder: !!email.reminder,
      inReplyTo,
      subject: inReplyTo ? null : newThreadSubject(kase, email.to.confirmed),
      text,
    };
  }

  private async roleOf(email: string, state: FlowCase, landlordEmail: string | undefined): Promise<Role | null> {
    const address = email.toLowerCase();
    if (address === state.requester.email.toLowerCase()) return state.requester.role;
    if (landlordEmail && address === landlordEmail.toLowerCase()) return "landlord";
    return (await this.contacts.whoIs(email))?.role ?? null;
  }

  private approvalRequest(caseId: number, replyTo: string | null, sender: string): string | undefined {
    if (!replyTo) return;
    const toLandlord = this.store.db
      .select()
      .from(outbox)
      .where(and(eq(outbox.caseId, caseId), eq(outbox.toRole, "landlord")))
      .orderBy(desc(outbox.id))
      .all();
    for (const request of toLandlord) {
      if (request.purpose !== "ask_approval" || request.toEmail.toLowerCase() !== sender.toLowerCase()) return;
      if (request.status === "sent" && request.messageId === replyTo) return request.text;
      if (!request.reminder) return;
    }
  }

  private unhandledMail(caseId: number): FlowMail[] {
    return this.store.db
      .select({ link: caseMessages, raw: messages.raw })
      .from(caseMessages)
      .innerJoin(messages, eq(messages.id, caseMessages.messageId))
      .where(and(eq(caseMessages.caseId, caseId), isNull(caseMessages.handledAt), ne(caseMessages.event, "sent")))
      .orderBy(asc(messages.date))
      .all()
      .map(({ link, raw }) => {
        const assessment = link.assessment as { topic?: TopicVerdict; urgency?: Urgency } | null;
        return {
          messageId: raw.id,
          from: raw.from.email,
          fromName: raw.from.name ?? null,
          event: link.event as MailEvent,
          details: link.details as FlowMail["details"],
          text: withoutQuotedOriginal(raw.text),
          asks: link.asks,
          approvalRequest: link.event === "approval" ? this.approvalRequest(caseId, raw.in_reply_to, raw.from.email) : undefined,
          topic: assessment?.topic ?? null,
          assessedUrgency: assessment?.urgency ?? null,
        };
      });
  }

  private untakenDecisions(caseId: number) {
    return this.store.db.select().from(decisions).where(and(eq(decisions.caseId, caseId), isNull(decisions.takenAt))).orderBy(asc(decisions.id)).all();
  }

  private latestInbound(caseId: number): string {
    const latest = this.store.db
      .select({ id: messages.id })
      .from(caseMessages)
      .innerJoin(messages, eq(messages.id, caseMessages.messageId))
      .where(and(eq(caseMessages.caseId, caseId), eq(messages.direction, "inbound")))
      .orderBy(desc(messages.date))
      .get();
    return latest?.id ?? "";
  }

  private moveAgain(caseId: number): void {
    this.store.db.update(cases).set({ work: "pending" }).where(and(eq(cases.id, caseId), eq(cases.work, "processing"))).run();
    console.log(`cases: #${caseId} changed hands during a step; the step was dropped and the case is moved again`);
  }

  private commit(outcome: CaseOutcome): void {
    const { kase, handOff, decided: decidedSteps, taken, timer, final, outgoing, blocked } = outcome;
    const entry = stamped(this.store);
    const now = new Date().toISOString();
    const serverTime = serverNow(this.store)?.toISOString() ?? null;
    const handover = blocked ?? stepsOf(outcome).map((step) => step?.handover).find(Boolean) ?? null;
    const wait = waitAfterStep(kase, final, outgoing, serverTime);
    this.store.db.transaction((tx) => {
      const current = tx.select({ control: cases.control }).from(cases).where(eq(cases.id, kase.id)).get();
      if (current?.control !== kase.control || latestHandOff(tx, kase.id) !== handOff) throw new ControlChanged();
      for (const { id, step } of decidedSteps) {
        tx.update(decisions).set({ takenAt: now }).where(eq(decisions.id, id)).run();
        tx.insert(events)
          .values(entry({ type: "case.step", caseId: kase.id, data: { decision: id, stage: step.stage, control: step.control, emails: step.emails.map(describe) }, why: step.row }))
          .run();
        if (step.handover) tx.insert(events).values(entry({ type: "case.handed_over", caseId: kase.id, why: step.handover })).run();
      }
      tx.update(cases)
        .set({
          stage: final.stage,
          control: final.control,
          facts: final.facts,
          handoverReason: handover ?? kase.handoverReason,
          waitingSince: wait.waitingSince,
          remindedAt: wait.remindedAt,
          closedAt: final.stage === "closed" ? (kase.closedAt ?? serverTime) : null,
        })
        .where(eq(cases.id, kase.id))
        .run();
      for (const { mail, step } of taken) {
        tx.update(caseMessages)
          .set({ handledAt: now })
          .where(and(eq(caseMessages.caseId, kase.id), eq(caseMessages.messageId, mail.messageId)))
          .run();
        if (!step) {
          tx.insert(events).values(entry({ type: "case.mail_while_with_a_person", caseId: kase.id, messageId: mail.messageId })).run();
          continue;
        }
        tx.insert(events)
          .values(
            entry({
              type: "case.step",
              caseId: kase.id,
              messageId: mail.messageId,
              data: { stage: step.stage, control: step.control, emails: step.emails.map(describe) },
              why: step.row,
            }),
          )
          .run();
        if (step.handover) {
          tx.insert(events).values(entry({ type: "case.handed_over", caseId: kase.id, messageId: mail.messageId, why: step.handover })).run();
        }
      }
      if (timer) {
        const { step } = timer;
        tx.insert(events)
          .values(entry({ type: "case.step", caseId: kase.id, data: { timer: timer.timer, stage: step.stage, control: step.control, emails: step.emails.map(describe) }, why: step.row }))
          .run();
        if (step.handover) tx.insert(events).values(entry({ type: "case.handed_over", caseId: kase.id, why: step.handover })).run();
      }
      queueEmails(tx, outgoing, serverTime);
      if (blocked) tx.insert(events).values(entry({ type: "guard.blocked", caseId: kase.id, why: blocked })).run();
      if (blocked) tx.insert(events).values(entry({ type: "case.handed_over", caseId: kase.id, why: blocked })).run();
      if (final.stage === "closed" && kase.stage !== "closed") {
        tx.insert(events).values(entry({ type: "case.closed", caseId: kase.id })).run();
      }
      if (final.stage !== "closed" && kase.stage === "closed") {
        tx.insert(events).values(entry({ type: "case.reopened", caseId: kase.id })).run();
      }
      tx.update(cases)
        .set({ work: "idle", attempts: 0 })
        .where(and(eq(cases.id, kase.id), eq(cases.work, "processing")))
        .run();
    });
    for (const { id, step } of decidedSteps) console.log(`cases: #${kase.id} decision ${id}: ${step.row} → ${step.stage}`);
    if (timer) console.log(`cases: #${kase.id} ${timer.step.row} → ${timer.step.stage}${timer.step.handover ? `, handed over: ${timer.step.handover}` : ""}`);
    for (const { mail, step } of taken) {
      if (step) console.log(`cases: #${kase.id} ${mail.messageId}: ${step.row} → ${step.stage}${step.handover ? `, handed over: ${step.handover}` : ""}`);
    }
  }

  private failed(kase: CaseRow, error: unknown): void {
    if (this.stopped) return;
    const attempts = kase.attempts + 1;
    const work = attempts >= STEP_ATTEMPTS ? "failed" : "pending";
    const entry = stamped(this.store);
    this.store.db.transaction((tx) => {
      tx.update(cases).set({ work, attempts }).where(eq(cases.id, kase.id)).run();
      tx.insert(events)
        .values(entry({ type: work === "failed" ? "case.failed" : "case.step_failed", caseId: kase.id, data: { attempts }, why: reason(error) }))
        .run();
    });
    this.retryAt.set(kase.id, Date.now() + this.retryAfterMs);
    console.error(`cases: could not move #${kase.id} (attempt ${attempts} of ${STEP_ATTEMPTS}): ${reason(error)}`);
  }
}

export function flowCaseOf(kase: CaseRow): FlowCase {
  return {
    kind: kase.kind,
    stage: kase.stage,
    control: kase.control,
    urgency: kase.urgency,
    trade: kase.trade,
    requester: { email: kase.requesterEmail, name: kase.requesterName ?? kase.requesterEmail, role: kase.requesterRole as Role | null },
    facts: kase.facts,
  };
}

class ControlChanged extends Error {
  constructor() {
    super("the case changed hands during the step");
  }
}

function stepsOf({ decided: decidedSteps, taken, timer }: CaseOutcome): (Step | null)[] {
  return [...decidedSteps.map(({ step }) => step), ...taken.map(({ step }) => step), ...(timer ? [timer.step] : [])];
}

function party(contact: { email: string; name: string }): Party {
  return { email: contact.email, name: contact.name };
}

function describe(email: PlannedEmail) {
  return { purpose: email.purpose, to: email.to.email, role: email.to.role };
}

function urgencyRank(urgency: Urgency): number {
  return URGENCIES.indexOf(urgency);
}

function reason(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
