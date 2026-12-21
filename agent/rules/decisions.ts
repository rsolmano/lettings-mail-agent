import type { CaseFacts, Party } from "../cases/facts.ts";
import type { FlowCase, FlowContext } from "../cases/flow.ts";
import type { DecisionAction, EmailPurpose } from "./vocabulary.ts";

export type CaseParties = Omit<FlowContext, "senderRole">;

export interface Choice {
  action: DecisionAction;
  label: string;
  detail: string;
}

export interface Unavailable {
  action: DecisionAction;
  label: string;
  whyNot: string;
}

export interface Choices {
  offered: Choice[];
  unavailable: Unavailable[];
}

export interface ResumeRequest {
  purpose: EmailPurpose;
  to: "requester" | "contractor" | "landlord";
  detail: string;
}

const CONTRACTOR_STAGES = new Set(["new", "need_details", "need_quote", "open"]);
const CONTACTS_UNREACHABLE = "contacts could not be reached";

export function decisionChoices(kase: FlowCase, parties: CaseParties | null): Choices {
  const options: [DecisionAction, string, string | { whyNot: string } | null][] = [
    ["get_contractor", "Get a contractor", contractorChoice(kase, parties)],
    ["reply_and_close", `Reply to ${firstName(kase.requester.name)} and close`, replyChoice(kase)],
    ["refuse_and_close", "Send the fixed refusal and close", kase.kind === "data_request" ? refusalChoice(kase) : null],
    ["resume", "Resume where it stopped", resumeChoice(kase, parties)],
    ["close", "Close without an email", "Nothing is sent; your decision is recorded on the case."],
  ];
  const offered: Choice[] = [];
  const unavailable: Unavailable[] = [];
  for (const [action, label, outcome] of options) {
    if (outcome === null) continue;
    if (typeof outcome === "string") offered.push({ action, label, detail: outcome });
    else unavailable.push({ action, label, whyNot: outcome.whyNot });
  }
  return { offered, unavailable };
}

export function untriedContractor(facts: CaseFacts, contractors: Party[]): Party | undefined {
  const tried = new Set(facts.triedContractors ?? []);
  return contractors.find((contractor) => !tried.has(contractor.email));
}

export function resumeRequest(kase: FlowCase, parties: CaseParties | null): ResumeRequest | { whyNot: string } {
  const { facts } = kase;
  const contractor = facts.contractor?.name;
  const landlord = parties?.landlord?.name;
  const requester = kase.requester.role !== null ? kase.requester.name : null;
  const quote = facts.quote?.amount;
  switch (kase.stage) {
    case "new":
      return { whyNot: "the agent had not started this case" };
    case "open":
    case "closed":
      return { whyNot: "the case waits for nobody" };
    case "need_details":
      return requester
        ? { purpose: "ask_details", to: "requester", detail: `Ask ${requester} again for the details still missing.` }
        : { whyNot: "the requester's address is not confirmed" };
    case "need_quote":
      return contractor
        ? { purpose: "ask_quote", to: "contractor", detail: `Ask ${contractor} again for a quote.` }
        : { whyNot: "no contractor has been asked yet" };
    case "need_approval":
      if (!parties) return { whyNot: CONTACTS_UNREACHABLE };
      if (!landlord) return { whyNot: "no landlord is on record for the property" };
      if (!contractor || quote === undefined) return { whyNot: "there is no quote to approve" };
      return { purpose: "ask_approval", to: "landlord", detail: `Ask ${landlord} again to approve ${contractor}'s £${quote} in writing.` };
    case "need_clarification":
      if (!facts.clarification || !contractor) return { whyNot: "no question is open" };
      if (facts.clarification.askedOf === "requester") {
        return requester
          ? { purpose: "ask_clarification", to: "requester", detail: `Put ${contractor}'s question to ${requester} again.` }
          : { whyNot: "the requester's address is not confirmed" };
      }
      return { purpose: "ask_clarification", to: "contractor", detail: `Ask ${contractor} again to answer the landlord's question.` };
    case "need_booking": {
      if (!parties) return { whyNot: CONTACTS_UNREACHABLE };
      if (!contractor || quote === undefined) return { whyNot: "there is no quote to book" };
      if (facts.clarification) return { whyNot: "a contractor question is still open" };
      const spendable = parties.limit !== null && (quote <= parties.limit || (facts.approval?.amount ?? 0) >= quote);
      if (!spendable) {
        const limit = parties.limit === null ? "no limit is on record" : `£${quote} is above the £${parties.limit} limit`;
        return { whyNot: `${limit} and the landlord has not approved it in writing; only the landlord can` };
      }
      return { purpose: "go_ahead", to: "contractor", detail: `Tell ${contractor} again to go ahead at £${quote}.` };
    }
    case "need_landlord_answer":
      if (!parties) return { whyNot: CONTACTS_UNREACHABLE };
      return landlord
        ? { purpose: "ask_permission", to: "landlord", detail: `Ask ${landlord} again for their answer.` }
        : { whyNot: "no landlord is on record for the property" };
  }
}

function contractorChoice(kase: FlowCase, parties: CaseParties | null): string | { whyNot: string } {
  if (kase.kind !== "repair") return { whyNot: "only for a repair" };
  if (!CONTRACTOR_STAGES.has(kase.stage)) return { whyNot: "a contractor has already quoted; resume instead" };
  if (!parties) return { whyNot: CONTACTS_UNREACHABLE };
  if (parties.contractors.length === 0) return { whyNot: `no contractor on record for ${kase.trade ?? "this repair"}` };
  const contractor = untriedContractor(kase.facts, parties.contractors);
  if (!contractor) return { whyNot: `every contractor for ${kase.trade} has been asked` };
  const limit =
    parties.limit === null
      ? ""
      : ` Up to £${parties.limit} they get the go-ahead; above it ${parties.landlord?.name ?? "the landlord"} is asked in writing first.`;
  return `Ask ${contractor.name} now and tell ${firstName(kase.requester.name)}, even if details are missing.${limit}`;
}

function replyChoice(kase: FlowCase): string | { whyNot: string } {
  if (kase.requester.role === null) return { whyNot: "the agent's own text never goes to an unconfirmed address" };
  return `The agent writes to ${kase.requester.name} from your decision; the case closes.`;
}

function refusalChoice(kase: FlowCase): string | null {
  if (kase.requester.role !== null) return null;
  return "The fixed text that confirms nothing about anyone; the case closes.";
}

function resumeChoice(kase: FlowCase, parties: CaseParties | null): string | { whyNot: string } {
  const request = resumeRequest(kase, parties);
  return "whyNot" in request ? request : `${request.detail} Written with your decision as guidance.`;
}

function firstName(name: string): string {
  return name.includes("@") ? name : (name.split(/\s+/)[0] ?? name);
}
