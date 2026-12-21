import type { Llm } from "../llm/llm.ts";
import { MAX_OUTPUT_TOKENS, MODELS } from "../llm/models.ts";
import { AGENCY_SIGNATURE } from "../rules/templates.ts";
import type { PlannedEmail } from "./flow.ts";
import { type CaseMailLine, type WriteCase, WRITTEN_EMAIL, WrittenEmailSchema, writeSystem, writeUser } from "./prompts/write.ts";

export async function writeEmail(llm: Llm, kase: WriteCase, email: PlannedEmail, mail: CaseMailLine[]): Promise<string> {
  const written = await llm.extract({
    purpose: `write ${email.purpose} for case #${kase.id}`,
    caseId: kase.id,
    messageId: email.about,
    model: MODELS.write,
    system: writeSystem(email, kase),
    user: writeUser(kase, mail),
    maxTokens: MAX_OUTPUT_TOKENS.write,
    name: WRITTEN_EMAIL,
    schema: WrittenEmailSchema,
  });
  const text = written.text.replace(/^\s*subject:[^\n]*\n+/i, "").trim();
  if (email.purpose !== "ask_approval") return text;
  const { quote, contractor } = kase.facts;
  if (!quote || !contractor) throw new Error("cannot request approval without the contractor and quote");
  return `Hello ${email.to.name},\n\n${text}\n\nDo you approve the £${quote.amount} quote from ${contractor.name} for this work? Please reply in writing with yes or no.\n\n${AGENCY_SIGNATURE}`;
}
