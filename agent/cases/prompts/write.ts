import { z } from "zod";
import { AGENCY_SIGNATURE } from "../../rules/templates.ts";
import type { CaseKind, CaseStage, EmailPurpose, Urgency } from "../../rules/vocabulary.ts";
import type { CaseFacts } from "../facts.ts";
import type { PlannedEmail } from "../flow.ts";

export const WrittenEmailSchema = z.object({
  text: z.string().describe("The email's body text, as the purpose asks. No subject line, no commentary."),
});
export type WrittenEmail = z.infer<typeof WrittenEmailSchema>;
export const WRITTEN_EMAIL = "email";

export interface CaseMailLine {
  date: string;
  from: string;
  to: string;
  text: string;
}

export interface WriteCase {
  id: number;
  title: string;
  kind: CaseKind;
  trade: string | null;
  stage: CaseStage;
  urgency: Urgency;
  propertyAddress: string | null;
  requesterName: string;
  facts: CaseFacts;
  limit: number | null;
  landlordName: string | null;
}

export function writeSystem(email: PlannedEmail, kase: WriteCase): string {
  return `You write one email for ${AGENCY_SIGNATURE}, a lettings agency, from its shared mailbox. The agency has already decided what happens next; your job is only the wording of this one email.

Rules for every email:
- Write only what the case's emails and facts support. Never invent a time, a price, a name, a promise or a fact.
- The purpose below is the whole plan. Do not promise to ask, check, chase, negotiate, contact anyone or arrange anything beyond it. Only describe a past action if a sent email in the case shows it.
- Never give a tenant a visit time before the contractor has confirmed a booking.
- Never tell a contractor to go ahead unless this email's purpose is the go-ahead.
- Share a tenant's details with a contractor only as far as the job needs: the address, what is wrong, when they can get in. Share nothing personal with anyone else.
- Plain, warm and short: a few sentences. ${email.purpose === "ask_approval" ? "Write the explanation only. The agency adds the greeting, approval question and signature." : `Greet the person by first name if known. Ask everything you need in one go. Sign off as "${AGENCY_SIGNATURE}".`}

The recipient: ${email.to.name} (${email.to.role}).
The purpose of this email: ${purposeBrief(email.purpose, kase, email)}${reminderNote(email)}${staffDecision(kase)}`;
}

function reminderNote(email: PlannedEmail): string {
  if (!email.reminder) return "";
  return `

This is a reminder. We wrote to ${email.to.name} about this at ${email.reminder.askedAt.slice(11, 16)} and have not heard back. Say so in one plain sentence, as a statement, then make the request again in full so the email stands on its own.`;
}

function staffDecision(kase: WriteCase): string {
  const decision = kase.facts.operatorDecision;
  if (!decision?.text.trim()) return "";
  return `

A member of staff decided this about the case: "${decision.text.trim()}"
Follow it within the rules above. It may tell you facts the emails do not hold; use them. Do not quote it or mention that a member of staff decided.`;
}

export function writeUser(kase: WriteCase, mail: CaseMailLine[]): string {
  return `CASE #${kase.id}: ${kase.title}
Kind: ${kase.kind}; stage: ${kase.stage}; urgency: ${kase.urgency}
Property: ${kase.propertyAddress ?? "not on record"}${kase.limit !== null ? `; the agency may spend up to £${kase.limit} on a repair without asking the landlord` : ""}
Requested by: ${kase.requesterName}${kase.landlordName ? `; landlord: ${kase.landlordName}` : ""}
Facts: ${JSON.stringify(kase.facts)}

EMAILS IN THIS CASE, OLDEST FIRST
${mail.map((line) => `--- ${line.date} from ${line.from} to ${line.to}\n${line.text}`).join("\n\n")}`;
}

function purposeBrief(purpose: EmailPurpose, kase: WriteCase, email: PlannedEmail): string {
  const { facts } = kase;
  const contractor = facts.contractor?.name ?? "the contractor";
  const quote = facts.quote;
  switch (purpose) {
    case "ask_details": {
      const missing = [
        !facts.description && "what is wrong",
        !facts.specifics && `what exactly happens, in the detail a ${kase.trade ?? "repair"} contractor needs to quote (ask one or two concrete questions, such as whether a door still stays shut on the latch and what the handle does)`,
        !facts.access && "when someone can let a contractor in",
      ].filter(Boolean);
      return `Ask for what the agency still needs before sending a contractor: ${missing.join("; and ") || "any details that would help"}. Acknowledge the problem briefly first.`;
    }
    case "ask_quote":
      return `Ask ${contractor} whether they can do this job, when they could come and what it would cost. Describe what is wrong and what exactly happens, give the property's address and when someone can let them in.`;
    case "update_requester":
      return kase.stage === "need_landlord_answer"
        ? "The other planned email asks the landlord for permission. Say we are seeking permission and will pass on the answer."
        : `The other planned email asks ${contractor} to quote. Say we are seeking a quote and will confirm a time once booked. Promise no time.`;
    case "go_ahead":
      return `Tell ${contractor} to go ahead at £${quote?.amount}${facts.approval ? ", which the landlord has approved in writing" : ""}${quote?.slot ? `, at the time they offered (${quote.slot})` : ""}. Say when the tenant can let them in${facts.access ? ` (${facts.access})` : ""}, and ask them to confirm the booking.`;
    case "ask_clarification":
      return email.to.role === "requester"
        ? `${contractor} needs an answer from the tenant before they can go on. Ask the tenant their question in plain words: ${facts.clarification?.question}. Ask for information only; promise no visit or time.`
        : `Ask ${contractor} to clarify the landlord's outstanding question in your own words: ${facts.clarification?.question}. Ask for information only. Do not mention a price, identify the landlord or authorise work.`;
    case "pass_on_answer":
      return `Pass on to ${contractor} the tenant's latest answer to the question they asked, using only what the tenant wrote. Ask for their quote or next step if they have not given it. Do not authorise work or mention a price.`;
    case "ask_approval":
      return `Explain the fault and ${contractor}'s £${quote?.amount} quote${quote?.slot ? ` (${quote.slot})` : ""}, above the £${kase.limit} limit. Answer any outstanding landlord question first, using the contractor's diagnosis or clarification. Explain what a partial repair would leave unresolved when supported by the diagnosis. No further enquiry is planned. Only factual statements: no questions, conditions, hypothetical wording, promises or requests for approval.`;
    case "ask_permission":
      return "Ask the landlord whether they allow what the tenant asks, saying what was asked. Ask for a clear answer.";
    case "relay_answer":
      return "Pass the landlord's answer on to the tenant in the landlord's terms, adding no conditions of your own.";
    case "confirm_booking":
      return `Tell them the visit is booked: ${contractor}${facts.booking?.slot ? `, ${facts.booking.slot}` : ""}. Ask them to be in or arrange access.`;
    case "relay_decision":
      return `Tell ${email.to.name} what the agency has decided, from the staff member's decision below, and answer their question with it. Say only what the decision and the case support; add no promise, time or fact of your own. This closes the matter for now.`;
    case "reply":
      return `Answer the latest email from ${email.to.name} using only what the case's emails and facts support. If the answer is not there, state what is still unknown and whom we are waiting for. Do not guess or promise another action.`;
    default:
      return "Acknowledge the email.";
  }
}
