import type { WaitingOn } from "../agent/cases/waiting.ts";
import type { CaseStage } from "../agent/rules/vocabulary.ts";
import { capitalised } from "./format.ts";

export const STAGE_LABELS: Record<CaseStage, string> = {
  new: "Opened, not yet acted on",
  need_details: "Details asked",
  need_quote: "Contractor asked",
  need_approval: "Approval asked",
  need_clarification: "Clarification requested",
  need_booking: "Booking asked",
  need_landlord_answer: "Question sent on",
  open: "In conversation",
  closed: "Closed",
};

export function waitingForLabel(waiting: WaitingOn, requesterRole: string | null): string {
  if (waiting === "operator") return "You";
  if (waiting === "requester") return capitalised(requesterRole ?? "requester");
  if (waiting === "nobody") return "—";
  return capitalised(waiting);
}
