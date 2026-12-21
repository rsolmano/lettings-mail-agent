import type { CaseControl, CaseStage } from "../rules/vocabulary.ts";
import type { CaseFacts } from "./facts.ts";

export type WaitingOn = "agent" | "requester" | "contractor" | "landlord" | "operator" | "nobody";

const BY_STAGE: Record<CaseStage, WaitingOn> = {
  new: "agent",
  need_details: "requester",
  need_quote: "contractor",
  need_approval: "landlord",
  need_clarification: "contractor",
  need_booking: "contractor",
  need_landlord_answer: "landlord",
  open: "nobody",
  closed: "nobody",
};

export function waitingOn(stage: CaseStage, control: CaseControl, facts: CaseFacts = {}): WaitingOn {
  if (control !== "agent") return "operator";
  if (stage === "need_clarification" && facts.clarification?.askedOf === "requester") return "requester";
  return BY_STAGE[stage];
}
