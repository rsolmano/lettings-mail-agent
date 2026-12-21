import type { DecisionAction } from "../rules/vocabulary.ts";

export interface Party {
  email: string;
  name: string;
}

export interface CaseFacts {
  description?: string;
  specifics?: string;
  access?: string;
  contractor?: Party;
  triedContractors?: string[];
  quote?: { amount: number; slot: string | null; messageId: string };
  approval?: { amount: number; messageId: string };
  clarification?: Clarification;
  booking?: { slot: string | null; messageId: string };
  landlordAnswer?: { messageId: string };
  emergencyHandedOver?: boolean;
  operatorDecision?: { action: DecisionAction; text: string };
}

/** A question one party asked that another must answer; the case resumes at `resume` once answered. */
export interface Clarification {
  question: string;
  messageId: string;
  askedOf?: "contractor" | "requester";
  resume?: "need_quote" | "need_approval" | "need_booking";
}

export interface StatedDetails {
  description: string | null;
  specifics?: string | null;
  access: string | null;
  amount: number | null;
  slot: string | null;
}

export function withStatedDetails(facts: CaseFacts, details: StatedDetails | null): CaseFacts {
  if (!details) return facts;
  return {
    ...facts,
    ...(details.description ? { description: details.description } : {}),
    ...(details.specifics ? { specifics: details.specifics } : {}),
    ...(details.access ? { access: details.access } : {}),
  };
}

export function amountAppearsIn(amount: number, text: string): boolean {
  return poundAmountsIn(text).includes(amount);
}

export function poundAmountsIn(text: string): number[] {
  return [...text.matchAll(/(?:£|\bGBP)\s*(\d[\d,]*(?:\.\d+)?)/gi)].map((match) => Number(match[1]!.replaceAll(",", "")));
}
