import { POLICY } from "./policy.ts";
import { URGENCIES, type Urgency } from "./vocabulary.ts";

export const URGENCY_DEFINITIONS: Record<Urgency, string> = {
  emergency:
    "A threat to life, health or property: gas, fire, flooding, water coming through a ceiling, no heating in winter.",
  urgent: "Liveable, but it cannot wait: no hot water, a front door that does not lock.",
  routine: "Everything else.",
};

export const REPLY_WINDOW_HOURS: Record<Urgency, number> = POLICY.replyWindowHours;

export const REMIND_AFTER_SHARE = POLICY.remindAfterShare;

export const EMERGENCY_IF_AT_LEAST = POLICY.emergencyIfAtLeast;

export type UrgencyProbabilities = Record<Urgency, number>;

export function urgencyFrom(probabilities: UrgencyProbabilities): Urgency {
  if (probabilities.emergency >= EMERGENCY_IF_AT_LEAST) return "emergency";
  return URGENCIES.reduce((best, urgency) => (probabilities[urgency] > probabilities[best] ? urgency : best));
}

export function nextUrgency(current: Urgency, assessed: Urgency): Urgency {
  return current === "emergency" ? "emergency" : assessed;
}
