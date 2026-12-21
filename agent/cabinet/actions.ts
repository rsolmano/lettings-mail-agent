import { and, eq, isNull } from "drizzle-orm";
import type { Contact } from "../../contract/types.ts";
import { latestMailWith, newThreadSubject } from "../cases/threads.ts";
import { NEW_CASE } from "../cases/triage.ts";
import { queueEmails } from "../outbox/outbox.ts";
import { operatorEmailRefused } from "../rules/guards.ts";
import { personalDetailsIn } from "../rules/privacy.ts";
import { flowCaseOf } from "../cases/steps.ts";
import { type CaseParties, type Choices, decisionChoices } from "../rules/decisions.ts";
import { DECISION_ACTIONS, isOneOf, URGENCIES } from "../rules/vocabulary.ts";
import type { Store } from "../store/db.ts";
import { stamped } from "../store/history.ts";
import { caseMessages, cases, decisions, events, messages } from "../store/schema.ts";

type Transaction = Parameters<Parameters<Store["db"]["transaction"]>[0]>[0];

function releaseUnhandledMail(tx: Transaction, caseId: number, entry: ReturnType<typeof stamped>): void {
  const released = tx
    .update(caseMessages)
    .set({ handledAt: new Date().toISOString() })
    .where(and(eq(caseMessages.caseId, caseId), isNull(caseMessages.handledAt)))
    .returning({ messageId: caseMessages.messageId })
    .all();
  for (const { messageId } of released) tx.insert(events).values(entry({ type: "case.mail_while_with_a_person", caseId, messageId })).run();
}

export type ActionResult = { done: string } | { refused: string };

export interface ReturnForm {
  action: string;
  text: string;
  urgency: string;
}

export function choicesFor(store: Store, caseId: number, parties: CaseParties | null): Choices | null {
  const kase = store.db.select().from(cases).where(eq(cases.id, caseId)).get();
  return kase ? decisionChoices(flowCaseOf(kase), parties) : null;
}

export function returnCase(store: Store, caseId: number, form: ReturnForm, parties: CaseParties | null): ActionResult {
  const choices = choicesFor(store, caseId, parties);
  if (!choices) return { refused: "There is no such case." };
  const action = form.action;
  const text = form.text.trim();
  if (!isOneOf(DECISION_ACTIONS, action)) return { refused: "Choose how the agent should continue." };
  const choice = choices.offered.find((offered) => offered.action === action);
  if (!choice) {
    const whyNot = choices.unavailable.find((unavailable) => unavailable.action === action)?.whyNot;
    return { refused: `That choice is not open for this case${whyNot ? `: ${whyNot}` : ""}.` };
  }
  if (action === "reply_and_close" && !text) return { refused: "Write what the agent should tell them." };
  const urgency = isOneOf(URGENCIES, form.urgency) ? form.urgency : null;
  const entry = stamped(store);
  const { at, simAt } = entry({ type: "case.returned" });
  return store.db.transaction((tx) => {
    const kase = tx.select().from(cases).where(eq(cases.id, caseId)).get()!;
    if (kase.control === "agent") return { refused: "The case is already with the agent." };
    const [decision] = tx
      .insert(decisions)
      .values({ caseId, action, text, urgency, at, simAt })
      .returning({ id: decisions.id })
      .all();
    releaseUnhandledMail(tx, caseId, entry);
    const changesUrgency = urgency !== null && urgency !== kase.urgency;
    tx.update(cases)
      .set({ control: "agent", work: "pending", handoverReason: null, ...(changesUrgency ? { urgency, urgencyWhy: "set by the operator" } : {}) })
      .where(eq(cases.id, caseId))
      .run();
    tx.insert(events)
      .values(entry({ type: "case.returned", caseId, data: { action, decision: decision!.id, from: kase.control }, why: text || choice.label }))
      .run();
    if (changesUrgency) {
      tx.insert(events).values(entry({ type: "urgency.set", caseId, data: { from: kase.urgency, to: urgency, by: "operator" }, why: "set by the operator" })).run();
    }
    return { done: `Returned to the agent: ${choice.label.toLowerCase()}.` };
  });
}

export interface OperatorRecipient {
  email: string;
  name: string;
  role: "requester" | "landlord" | "contractor";
  confirmed: boolean;
  note: string;
}

export function recipientsFor(store: Store, caseId: number, parties: CaseParties | null): OperatorRecipient[] {
  const kase = store.db.select().from(cases).where(eq(cases.id, caseId)).get();
  if (!kase) return [];
  const requesterRole = kase.requesterRole ?? "unknown address";
  const candidates: OperatorRecipient[] = [
    { email: kase.requesterEmail, name: kase.requesterName ?? kase.requesterEmail, role: "requester", confirmed: kase.requesterRole !== null, note: requesterRole },
    ...(parties?.landlord ? [{ ...parties.landlord, role: "landlord" as const, confirmed: true, note: "landlord" }] : []),
    ...(kase.facts.contractor ? [{ ...kase.facts.contractor, role: "contractor" as const, confirmed: true, note: "contractor on the case" }] : []),
    ...(parties?.contractors ?? []).map((contractor) => ({ ...contractor, role: "contractor" as const, confirmed: true, note: `contractor for ${kase.trade}` })),
  ];
  const seen = new Set<string>();
  return candidates.filter((recipient) => {
    const key = recipient.email.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function takeOver(store: Store, caseId: number): ActionResult {
  const entry = stamped(store);
  return store.db.transaction((tx) => {
    const kase = tx.select().from(cases).where(eq(cases.id, caseId)).get();
    if (!kase) return { refused: "There is no such case." };
    if (kase.control === "taken_over") return { refused: "You have already taken this case over." };
    if (kase.stage === "closed" && kase.control === "agent") return { refused: "The case is closed." };
    tx.update(cases).set({ control: "taken_over" }).where(eq(cases.id, caseId)).run();
    const superseded = tx
      .update(decisions)
      .set({ takenAt: new Date().toISOString() })
      .where(and(eq(decisions.caseId, caseId), isNull(decisions.takenAt)))
      .returning({ id: decisions.id })
      .all();
    for (const { id } of superseded) tx.insert(events).values(entry({ type: "decision.superseded", caseId, data: { decision: id }, why: "the operator took the case over" })).run();
    tx.insert(events).values(entry({ type: "case.taken_over", caseId, data: { from: kase.control } })).run();
    return { done: "You have taken the case over. The agent sends nothing on it until you return or close it." };
  });
}

export function closeByOperator(store: Store, caseId: number): ActionResult {
  const entry = stamped(store);
  const { simAt } = entry({ type: "case.closed" });
  return store.db.transaction((tx) => {
    const kase = tx.select().from(cases).where(eq(cases.id, caseId)).get();
    if (!kase) return { refused: "There is no such case." };
    if (kase.control !== "taken_over") return { refused: "Only a case you have taken over can be closed here." };
    releaseUnhandledMail(tx, caseId, entry);
    tx.update(cases)
      .set({ control: "agent", stage: "closed", work: "idle", handoverReason: null, closedAt: simAt ?? kase.closedAt })
      .where(eq(cases.id, caseId))
      .run();
    tx.insert(events).values(entry({ type: "case.closed", caseId, why: "closed by the operator" })).run();
    return { done: "Case closed. The agent answers new mail about it and reopens it for you if something needs doing." };
  });
}

export interface OperatorEmailForm {
  to: string;
  text: string;
}

export function sendAsOperator(
  store: Store,
  caseId: number,
  form: OperatorEmailForm,
  parties: CaseParties | null,
  people: Contact[] | null,
): ActionResult {
  const kase = store.db.select().from(cases).where(eq(cases.id, caseId)).get();
  if (!kase) return { refused: "There is no such case." };
  if (kase.control !== "taken_over") return { refused: "Take the case over before writing from here." };
  const text = form.text.trim();
  if (!text) return { refused: "The email is empty." };
  const recipient = recipientsFor(store, caseId, parties).find((candidate) => candidate.email.toLowerCase() === form.to.toLowerCase());
  if (!recipient) return { refused: "Choose one of the case's people to write to." };
  if (!recipient.confirmed && people === null) return { refused: "Contacts could not be reached to check the email for personal data; try again." };
  const refusal = operatorEmailRefused({
    toRole: recipient.role,
    confirmed: recipient.confirmed,
    text,
    facts: kase.facts,
    limit: parties?.limit ?? null,
    personalDetails: recipient.confirmed ? [] : personalDetailsIn(text, people ?? []),
  });
  const entry = stamped(store);
  if (refusal) {
    store.db.insert(events).values(entry({ type: "operator.refused", caseId, data: { to: recipient.email }, why: refusal })).run();
    return { refused: `Not sent: ${refusal}.` };
  }
  const inReplyTo = latestMailWith(store, caseId, recipient.email);
  const serverTime = entry({ type: "operator.sent" }).simAt ?? null;
  store.db.transaction((tx) => {
    queueEmails(
      tx,
      [
        {
          caseId,
          toEmail: recipient.email,
          toName: recipient.name,
          toRole: recipient.role,
          purpose: "operator_email",
          inReplyTo,
          subject: inReplyTo ? null : newThreadSubject(kase, recipient.confirmed),
          text,
        },
      ],
      serverTime,
    );
    tx.insert(events).values(entry({ type: "operator.sent", caseId, data: { to: recipient.email } })).run();
  });
  return { done: `Queued to ${recipient.name}.` };
}

export const NOT_A_CASE = "none";

export function resolveHeld(store: Store, messageId: string, answer: string, candidateIds: number[]): ActionResult {
  const caseId = Number(answer);
  const known = answer === NEW_CASE || answer === NOT_A_CASE || candidateIds.includes(caseId);
  if (!known) return { refused: "Choose one of the cases shown, a new case, or not a case." };
  const entry = stamped(store);
  return store.db.transaction((tx) => {
    const held = tx.select({ status: messages.status }).from(messages).where(eq(messages.id, messageId)).get();
    if (!held) return { refused: "There is no such email." };
    if (held.status !== "awaiting_operator") return { refused: "This email has already been resolved." };
    if (answer === NOT_A_CASE) {
      tx.update(messages).set({ status: "done" }).where(eq(messages.id, messageId)).run();
      tx.insert(events).values(entry({ type: "mail.no_case", messageId, why: "a person decided it is not a case" })).run();
      return { done: "Listed as not a case. Nothing is sent." };
    }
    tx.update(messages).set({ status: "new", attempts: 0, operatorCase: answer }).where(eq(messages.id, messageId)).run();
    tx.insert(events).values(entry({ type: "mail.resolved", messageId, data: { answer } })).run();
    return { done: answer === NEW_CASE ? "The agent opens a new case for it." : `The agent takes it into case #${caseId}.` };
  });
}
