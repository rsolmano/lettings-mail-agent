import type { Contact, Message } from "../../../contract/types.ts";
import { z } from "zod";
import { CASE_KIND_MEANINGS, CASE_KINDS, MAIL_EVENT_MEANINGS, MAIL_EVENTS } from "../../rules/vocabulary.ts";
import type { CandidateCase } from "../candidates.ts";

const Details = z.object({
  description: z.string().nullable().describe("What is wrong or what is asked, in a sentence."),
  specifics: z
    .string()
    .nullable()
    .describe(
      "How the fault behaves, beyond what is wrong, in the detail a contractor needs to diagnose it: whether a door stays shut on the latch and what the handle does, where water comes from, an error code. It must add something the description does not: 'the key turns but the door doesn't lock' only says what is wrong, so specifics is null.",
    ),
  access: z.string().nullable().describe("When someone can get into the property."),
  amount: z.number().nullable().describe("A price in pounds."),
  slot: z.string().nullable().describe("A time offered or booked for a visit."),
});

const UnderstoodItemSchema = z.object({
  case_id: z.number().int().nullable().describe("The number of an existing case from the list, or null for a new case."),
  sure: z.boolean().describe("False only when it may be case_id but you cannot tell."),
  event: z.enum(MAIL_EVENTS).describe("What the email means for the case."),
  kind: z.enum(CASE_KINDS).nullable().describe("New cases only."),
  title: z.string().nullable().describe('New cases only: a short title, such as "Front door does not lock".'),
  trade: z.string().nullable().describe("Repairs only: one of the contractors' trades."),
  details: Details.nullable().describe("Only what the email itself states."),
  asks: z.boolean().describe("True if the email asks the agency something or expects an answer."),
  why: z.string().describe("One sentence: why this case and this event."),
});

export const UnderstandingSchema = z.object({
  items: z.array(UnderstoodItemSchema).describe("One item per separate problem or request; empty if the email needs nothing."),
  not_a_case: z.string().nullable().describe("When there are no items: why the email needs nothing."),
});

export const UNDERSTANDING = "understanding";

export type UnderstoodItem = z.infer<typeof UnderstoodItemSchema>;
export type Understanding = z.infer<typeof UnderstandingSchema>;

export function understandSystem(trades: string[]): string {
  return `You read one email that arrived in the shared mailbox of a lettings agency, and record which case or cases it belongs to and what it means for each.

A case is one problem or request being seen through, such as one repair or one question. A thread is not a case: one email can raise two separate problems (give two items), and a follow-up about the same problem can arrive in a new thread or from another person involved (a contractor, the landlord).

For each separate problem or request, give one item:
- case_id: the number of an existing case below when the email is about that same problem; null when it is a new one. Use only numbers from the list.
- sure: false only when it might be that existing case but you cannot tell, for example the same tenant with what may be a different fault. Otherwise true.
- event: for a new case "opening". For an existing case, one of:
${eventLines()}
- kind: for a new case one of:
${kindLines()}
  null for an existing case.
- title: for a new case, a short title in plain English; null otherwise.
- trade: for a repair, the trade it needs, one of: ${trades.length > 0 ? trades.join(", ") : "(no contractors known)"}; null otherwise or if none fits.
- details: only what the email itself states, null for anything it does not.
- asks: true if the email asks the agency something or expects an answer.
- why: one sentence.

If the email needs nothing and belongs to no case, such as an automatic reply from someone not involved in any case, give no items and say why in not_a_case. An automatic reply from someone involved in a case is an item with event no_reply_needed. An email that asks the agency for something is always a case, even one the agency must refuse, such as personal details asked for by an unknown address: that is a new data_request case. Deciding what to answer is not your job.

Do not judge urgency and do not answer the email.`;
}

export type StaffAnswer = { caseId: number } | "new";

export function understandUser(message: Message, text: string, sender: Contact | null, candidates: CandidateCase[], staffAnswer: StaffAnswer | null = null): string {
  return `EMAIL
From: ${address(message.from.name, message.from.email)}
Who: ${describeSender(sender)}
Date: ${message.date}
Subject: ${message.subject}
Thread: ${message.thread_id}${message.in_reply_to ? `, a reply to ${message.in_reply_to}` : ", not a reply"}

${text}

CASES THAT MAY BE RELATED
${candidates.length > 0 ? candidates.map((candidate) => describeCase(candidate, message.in_reply_to)).join("\n\n") : "None."}${staffAnswer ? `

A MEMBER OF STAFF HAS DECIDED
${staffAnswer === "new" ? "This email starts a new case; it belongs to no existing case." : `This email belongs to case #${staffAnswer.caseId}.`} Take that as settled and be sure.` : ""}`;
}

function eventLines(): string {
  return MAIL_EVENTS.filter((event) => event !== "opening")
    .map((event) => `  ${event}: ${MAIL_EVENT_MEANINGS[event]}`)
    .join("\n");
}

function kindLines(): string {
  return CASE_KINDS.map((kind) => `  ${kind}: ${CASE_KIND_MEANINGS[kind]}`).join("\n");
}

function describeSender(sender: Contact | null): string {
  if (!sender) return "an address the agency has no record of";
  const properties = sender.properties.map((property) => property.address).join("; ");
  const trades = sender.trades.join(", ");
  return [sender.role, properties && `of ${properties}`, trades && `trades: ${trades}`].filter(Boolean).join(", ");
}

function describeCase(candidate: CandidateCase, replyTo: string | null): string {
  const who = [candidate.requesterName ?? candidate.requesterEmail, candidate.requesterRole ?? "unknown address"].join(", ");
  const mail = candidate.mail.map((entry) => {
    const source = entry.id === replyTo ? "reply target" : entry.id === candidate.facts.quote?.messageId ? "current quote" : null;
    const body = source ? `[${source} ${entry.id}] ${entry.text}` : oneLine(entry.text);
    return `  ${entry.date} ${entry.from}, "${entry.subject}": ${body}`;
  });
  return [
    `#${candidate.id} "${candidate.title}": ${candidate.kind}${candidate.trade ? ` (${candidate.trade})` : ""}, stage ${candidate.stage}`,
    `  requested by ${who}${candidate.propertyAddress ? `, ${candidate.propertyAddress}` : ""}`,
    `  Known: ${knownFacts(candidate.facts)}`,
    ...(candidate.facts.clarification ? [`  Awaiting contractor clarification: ${candidate.facts.clarification.question}`] : []),
    ...mail,
  ].join("\n");
}

function knownFacts(facts: CandidateCase["facts"]): string {
  const known = [
    facts.description && `problem: ${facts.description}`,
    facts.specifics && `what exactly happens: ${facts.specifics}`,
    facts.access && `access: ${facts.access}`,
    facts.contractor && `contractor: ${facts.contractor.name}`,
    facts.quote && `quote: £${facts.quote.amount}${facts.quote.slot ? `, ${facts.quote.slot}` : ""}`,
  ].filter(Boolean);
  return known.length > 0 ? known.join("; ") : "nothing yet";
}

function address(name: string | undefined, email: string): string {
  return name ? `${name} <${email}>` : email;
}

function oneLine(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > 300 ? `${flat.slice(0, 300)}…` : flat;
}
