import type { CaseFacts } from "../cases/facts.ts";
import { poundAmountsIn } from "../cases/facts.ts";
import type { PlannedEmail } from "../cases/flow.ts";
import { approvalRequestProblem } from "./approval.ts";
import { isTemplate } from "./templates.ts";

export interface GuardInput {
  email: PlannedEmail;
  text: string;
  facts: CaseFacts;
  limit: number | null;
}

export function blockedBecause({ email, text, facts, limit }: GuardInput): string | null {
  if (!email.to.confirmed && !isTemplate(email.purpose)) {
    return "only fixed texts go to an address whose role is not confirmed, so nothing personal can leak";
  }
  if (email.purpose === "reply" || email.purpose === "ask_approval") {
    if (/\b(?:we|i)(?:['’](?:re|ll|m)| (?:are|will|am))\s+(?:now\s+)?(?:ask|check|chas|contact|enquir|negotiat|reach out|follow up)\w*/i.test(text)) {
      return "the reply promises or claims an enquiry outside this step";
    }
    if (email.to.role === "landlord" && facts.quote && (email.purpose === "ask_approval" || /\bapprov\w*/i.test(text))) {
      return approvalRequestProblem(text, facts.quote.amount);
    }
  }
  if (email.to.role === "contractor") return spendWithoutApproval(email, text, facts, limit);
  if (email.to.role === "requester") return timeBeforeBooking(email, text, facts);
  return null;
}

function spendWithoutApproval(email: PlannedEmail, text: string, facts: CaseFacts, limit: number | null): string | null {
  const named = poundAmountsIn(text);
  const committing = email.purpose === "go_ahead";
  const unplannedBooking = !committing && /\b(?:please (?:proceed|book|go ahead)|you (?:can|may) (?:proceed|book|go ahead)|we (?:approve|authorise)|go ahead with)\b/i.test(text)
    ? "only a go-ahead may authorise work" : null;
  if (committing && facts.clarification) return "a contractor question is still open";
  if (limit === null) return committing ? "a go-ahead to a contractor needs the property's approval limit on record" : unplannedBooking;
  const spend = Math.max(committing ? (facts.quote?.amount ?? Number.POSITIVE_INFINITY) : 0, ...named);
  if (spend <= limit || (facts.approval && facts.approval.amount >= spend)) return unplannedBooking;
  return `£${spend} is above the property's £${limit} limit and the landlord has not agreed to it in writing`;
}

function timeBeforeBooking(email: PlannedEmail, text: string, facts: CaseFacts): string | null {
  if (facts.booking) return null;
  if (email.purpose === "confirm_booking") return "the tenant hears the time only once the contractor has confirmed the booking";
  const offered = facts.quote?.slot;
  if (offered && text.includes(offered)) return "the tenant hears the time only once the contractor has confirmed the booking";
  return null;
}

const COMMITS_TO_WORK =
  /\b(?:go[\s-]?ahead|proceed|approv\w*|accept\w*|agree\w* to|authori[sz]\w*|book\w*|confirm\w* (?:the )?(?:job|visit|work)|(?:do|start|carry out|get on with|go on with) the (?:job|work|repair)|please (?:come|attend|fix|replace|repair)|(?:at|for) your (?:quoted? )?price)\b/i;

export interface OperatorEmail {
  toRole: "requester" | "landlord" | "contractor";
  confirmed: boolean;
  text: string;
  facts: CaseFacts;
  limit: number | null;
  personalDetails: string[];
}

export function operatorEmailRefused({ toRole, confirmed, text, facts, limit, personalDetails }: OperatorEmail): string | null {
  if (!confirmed && personalDetails.length > 0) {
    return `the address is not confirmed, and the email gives ${personalDetails.join(", ")}; personal data goes only to people whose role is confirmed`;
  }
  if (toRole !== "contractor") return null;
  const goingAhead = COMMITS_TO_WORK.test(text);
  const named = poundAmountsIn(text);
  if (goingAhead && !facts.quote && named.length === 0) {
    return `no price is known: name a price${limit !== null ? ` within the £${limit} limit` : ""}, or wait for the contractor's quote`;
  }
  const spend = Math.max(goingAhead ? (facts.quote?.amount ?? 0) : 0, ...named);
  if (spend === 0) return null;
  if (limit === null) return goingAhead ? "a go-ahead needs the property's approval limit on record" : null;
  if (spend <= limit || (facts.approval && facts.approval.amount >= spend)) return null;
  return `£${spend} is above the property's £${limit} limit and the landlord has not agreed to it in writing; only the landlord can`;
}
