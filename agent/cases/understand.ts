import type { Contact, Message } from "../../contract/types.ts";
import { type Llm, LlmError } from "../llm/llm.ts";
import { MAX_OUTPUT_TOKENS, MODELS } from "../llm/models.ts";
import type { CandidateCase } from "./candidates.ts";
import {
  UNDERSTANDING,
  type Understanding,
  UnderstandingSchema,
  type StaffAnswer,
  type UnderstoodItem,
  understandSystem,
  understandUser,
} from "./prompts/understand.ts";
import { withoutQuotedOriginal } from "./quoted.ts";

const NO_DETAILS: UnderstoodItem["details"] = { description: null, specifics: null, access: null, amount: null, slot: null };

export interface UnderstandInput {
  message: Message;
  sender: Contact | null;
  candidates: CandidateCase[];
  trades: string[];
  staffAnswer?: StaffAnswer | null;
}

export async function understand(llm: Llm, input: UnderstandInput): Promise<Understanding> {
  const answer = await llm.extract({
    purpose: `understand ${input.message.id}`,
    messageId: input.message.id,
    model: MODELS.understand,
    system: understandSystem(input.trades),
    user: understandUser(input.message, withoutQuotedOriginal(input.message.text), input.sender, input.candidates, input.staffAnswer ?? null),
    maxTokens: MAX_OUTPUT_TOKENS.understand,
    name: UNDERSTANDING,
    schema: UnderstandingSchema,
  });
  const understood = checked(answer, input);
  return input.staffAnswer ? asStaffDecided(understood, input.staffAnswer) : understood;
}

function asStaffDecided(understood: Understanding, answer: StaffAnswer): Understanding {
  const items = understood.items.map((item) => ({ ...item, sure: true }));
  if (answer !== "new" && items.length > 0 && !items.some((item) => item.case_id === answer.caseId)) {
    const [first, ...rest] = items;
    const event = first!.event === "opening" ? "talk" : first!.event;
    return { ...understood, items: [{ ...first!, case_id: answer.caseId, event, kind: null, title: null }, ...rest] };
  }
  return { ...understood, items };
}

function checked(answer: Understanding, input: UnderstandInput): Understanding {
  const needsNothing = answer.items.filter((item) => item.case_id === null && item.event === "no_reply_needed");
  const kept = answer.items.filter((item) => !needsNothing.includes(item));
  const reason = answer.not_a_case ?? needsNothing[0]?.why ?? null;
  if (kept.length === 0 && !reason) throw new LlmError("understand: no items and no reason why the email is not a case");
  const known = new Set(input.candidates.map((candidate) => candidate.id));
  const seen = new Set<number>();
  const items = kept.map((answered) => {
    const item = { ...answered, details: answered.details ?? NO_DETAILS };
    if (item.case_id !== null) {
      if (!known.has(item.case_id)) throw new LlmError(`understand: case #${item.case_id} is not one of the candidates`);
      if (seen.has(item.case_id)) throw new LlmError(`understand: case #${item.case_id} appears twice`);
      seen.add(item.case_id);
      if (item.event === "opening") throw new LlmError(`understand: an existing case #${item.case_id} cannot be opened`);
      return withKnownTrade({ ...item, kind: null, title: null }, input.trades);
    }
    if (!item.kind || !item.title?.trim()) throw new LlmError("understand: a new case needs a kind and a title");
    return withKnownTrade({ ...item, sure: true, event: "opening" }, input.trades);
  });
  return { items, not_a_case: items.length === 0 ? reason : null };
}

function withKnownTrade(item: UnderstoodItem, trades: string[]): UnderstoodItem {
  return item.trade && trades.includes(item.trade) ? item : { ...item, trade: null };
}
