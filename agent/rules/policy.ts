import { POLICY_VARIABLES as NAMES } from "./policy-variables.ts";
import { CASE_KINDS, type CaseKind, isOneOf, type Urgency } from "./vocabulary.ts";

export interface Policy {
  agencyName: string;
  replyWindowHours: Record<Urgency, number>;
  remindAfterShare: number;
  approvalLimitCap: number | null;
  forAPersonKinds: readonly CaseKind[];
  emergencyIfAtLeast: number;
  handOverUnlessNoneAtLeast: number;
  casesAtOnce: number;
  sendersAtOnce: number;
  modelTimeoutMs: number;
}

export const DEFAULT_POLICY: Policy = {
  agencyName: "Harbour Lane Lettings",
  replyWindowHours: { emergency: 1, urgent: 4, routine: 24 },
  remindAfterShare: 0.5,
  approvalLimitCap: null,
  forAPersonKinds: ["account_query", "complaint", "tenancy", "other"],
  emergencyIfAtLeast: 0.3,
  handOverUnlessNoneAtLeast: 0.6,
  casesAtOnce: 3,
  sendersAtOnce: 4,
  modelTimeoutMs: 90_000,
};

export interface PolicyReading {
  policy: Policy;
  problems: string[];
}

type Env = Record<string, string | undefined>;

export function readPolicy(env: Env): PolicyReading {
  const problems: string[] = [];
  const optional = (name: string, accepts: (value: number) => boolean, expected: string): number | null => {
    const raw = env[name]?.trim();
    if (!raw) return null;
    const value = Number(raw);
    if (Number.isFinite(value) && accepts(value)) return value;
    problems.push(`${name} must be ${expected}, got "${raw}".`);
    return null;
  };
  const number = (name: string, fallback: number, accepts: (value: number) => boolean, expected: string): number =>
    optional(name, accepts, expected) ?? fallback;
  const positive = (value: number) => value > 0;
  const share = (value: number) => value >= 0 && value <= 1;
  const count = (value: number) => Number.isInteger(value) && value >= 1;
  const defaults = DEFAULT_POLICY;
  const windows = defaults.replyWindowHours;

  const policy: Policy = {
    agencyName: env[NAMES.agencyName]?.trim() || defaults.agencyName,
    replyWindowHours: {
      emergency: number(NAMES.replyHoursEmergency, windows.emergency, positive, "a positive number of hours"),
      urgent: number(NAMES.replyHoursUrgent, windows.urgent, positive, "a positive number of hours"),
      routine: number(NAMES.replyHoursRoutine, windows.routine, positive, "a positive number of hours"),
    },
    remindAfterShare: number(NAMES.remindAfterShare, defaults.remindAfterShare, (value) => value >= 0 && value < 1, "from 0 (no reminder) up to but not including 1"),
    approvalLimitCap: optional(NAMES.approvalLimitCap, (value) => value >= 0, "an amount in pounds, 0 or more"),
    forAPersonKinds: kinds(env[NAMES.forAPersonKinds], defaults.forAPersonKinds, problems),
    emergencyIfAtLeast: number(NAMES.emergencyIfAtLeast, defaults.emergencyIfAtLeast, share, "a probability from 0 to 1"),
    handOverUnlessNoneAtLeast: number(NAMES.handOverUnlessNoneAtLeast, defaults.handOverUnlessNoneAtLeast, share, "a probability from 0 to 1"),
    casesAtOnce: number(NAMES.casesAtOnce, defaults.casesAtOnce, count, "a whole number, 1 or more"),
    sendersAtOnce: number(NAMES.sendersAtOnce, defaults.sendersAtOnce, count, "a whole number, 1 or more"),
    modelTimeoutMs: number(NAMES.modelTimeoutMs, defaults.modelTimeoutMs, count, "a whole number of milliseconds"),
  };
  return { policy, problems };
}

function kinds(raw: string | undefined, fallback: readonly CaseKind[], problems: string[]): readonly CaseKind[] {
  if (raw === undefined || raw.trim() === "") return fallback;
  if (raw.trim() === "none") return [];
  const named = raw.split(",").map((kind) => kind.trim()).filter(Boolean);
  const unknown = named.filter((kind) => !isOneOf(CASE_KINDS, kind));
  if (unknown.length > 0) {
    problems.push(`${NAMES.forAPersonKinds} names unknown case kinds (${unknown.join(", ")}); use "none" or any of: ${CASE_KINDS.join(", ")}.`);
    return fallback;
  }
  return named as CaseKind[];
}

export function describePolicy(policy: Policy): string {
  const { replyWindowHours: hours } = policy;
  return [
    `agency "${policy.agencyName}"`,
    `reply within ${hours.emergency} h / ${hours.urgent} h / ${hours.routine} h (emergency / urgent / routine)`,
    policy.remindAfterShare === 0 ? "no reminders" : `reminder at ${Math.round(policy.remindAfterShare * 100)}% of the wait`,
    policy.approvalLimitCap === null ? "approval limit as on record" : `approval limit capped at £${policy.approvalLimitCap}`,
    `to a person: ${policy.forAPersonKinds.join(", ") || "no kind"}`,
    `emergency if p ≥ ${policy.emergencyIfAtLeast}`,
    `hand over unless "nothing" p ≥ ${policy.handOverUnlessNoneAtLeast}`,
    `${policy.casesAtOnce} cases and ${policy.sendersAtOnce} senders at once`,
    `model timeout ${policy.modelTimeoutMs / 1000} s`,
  ].join(" · ");
}

export const POLICY: Policy = readPolicy(process.env).policy;
