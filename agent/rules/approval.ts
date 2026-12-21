import type { Property } from "../../contract/types.ts";
import { amountAppearsIn, poundAmountsIn } from "../cases/facts.ts";
import { POLICY } from "./policy.ts";

const CONDITION = /\b(?:if|unless|provided|providing|assuming|subject to|on condition|as long as|only when|contingent on)\b/i;

export function approvalRequestProblem(text: string, amount: number): string | null {
  if (CONDITION.test(text) || text.split("?").length > 2) return "the request for written approval is conditional or asks several questions";
  if (!amountAppearsIn(amount, text)) return `the request for written approval does not name the £${amount} quote`;
  return null;
}

export function approvalProblem(request: string | undefined, reply: string, quote: number, stated: number | null): string | null {
  if (stated !== null && stated < quote) return `the landlord approved £${stated}, the quote is £${quote}`;
  if (!request) return "the approval does not answer the latest sent request for this quote";
  const problem = approvalRequestProblem(request, quote);
  if (problem) return problem;
  if (CONDITION.test(reply) || reply.includes("?")) return "the landlord's approval may be conditional";
  if (poundAmountsIn(reply).some((amount) => amount < quote)) {
    return `the landlord's approval may not cover the £${quote} quote`;
  }
  return null;
}

export function approvalLimit(property: Pick<Property, "approval_limit"> | null | undefined, cap = POLICY.approvalLimitCap): number | null {
  if (!property) return null;
  const onRecord = property.approval_limit.amount;
  return cap === null ? onRecord : Math.min(onRecord, cap);
}
