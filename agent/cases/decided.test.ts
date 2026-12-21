import { describe, expect, test } from "bun:test";
import { decisionChoices } from "../rules/decisions.ts";
import type { CaseFacts } from "./facts.ts";
import { decided, type FlowCase, type FlowContext, type FlowDecision } from "./flow.ts";

const ben = { email: "ben.cole@example.com", name: "Ben Cole", role: "tenant" as const };
const june = { email: "june.foster@example.com", name: "June Foster", role: "landlord" as const };
const stranger = { email: "checks@cedar-references.example", name: "Cedar Reference Services", role: null };
const brightwater = { email: "jobs@brightwater.example", name: "Brightwater Plumbing" };
const marlowe = { email: "jobs@marlowelocks.example", name: "Marlowe Locks" };
const hannah = { email: "hannah.okafor@example.com", name: "Hannah Okafor" };
const owen = { email: "owen.shaw@example.com", name: "Owen Shaw" };

const harbour: FlowContext = { limit: 250, landlord: hannah, contractors: [brightwater], senderRole: "tenant" };
const ashGrove: FlowContext = { limit: 200, landlord: owen, contractors: [marlowe], senderRole: "tenant" };

function kase(extra: Partial<FlowCase>): FlowCase {
  return {
    kind: "repair",
    stage: "new",
    control: "agent",
    urgency: "emergency",
    trade: "plumbing",
    requester: ben,
    facts: { description: "water through the bathroom light fitting", emergencyHandedOver: true },
    ...extra,
  };
}

const leoEmergency = kase({});
const ingridQuery = kase({ kind: "account_query", urgency: "routine", trade: null, requester: june, facts: {} });
const strangerRequest = kase({ kind: "data_request", urgency: "routine", trade: null, requester: stranger, stage: "open", facts: {} });

const quoted: CaseFacts = { description: "door", specifics: "key spins", access: "home", contractor: marlowe, triedContractors: [marlowe.email], quote: { amount: 290, slot: "today 14–16", messageId: "msg_quote" } };
const maya = { email: "maya.ellis@example.com", name: "Maya Ellis", role: "tenant" as const };
const mayaAt = (stage: FlowCase["stage"], facts: CaseFacts = quoted) => kase({ stage, trade: "locks", urgency: "urgent", requester: maya, facts });

const decision = (action: FlowDecision["action"], text = ""): FlowDecision => ({ action, text, about: "msg_latest" });
const offered = (choices: ReturnType<typeof decisionChoices>) => choices.offered.map((choice) => choice.action);
const whyNot = (choices: ReturnType<typeof decisionChoices>, action: string) => choices.unavailable.find((choice) => choice.action === action)?.whyNot;
const purposes = (step: ReturnType<typeof decided>) => step.emails.map((email) => `${email.purpose} → ${email.to.email}`);

describe("what the operator may choose when returning a case", () => {
  test("Ben's emergency can get a contractor, be answered and closed, or closed; resuming needs a started case", () => {
    const choices = decisionChoices(leoEmergency, harbour);
    expect(offered(choices)).toEqual(["get_contractor", "reply_and_close", "close"]);
    expect(choices.offered[0]!.detail).toContain("Ask Brightwater Plumbing now");
    expect(choices.offered[0]!.detail).toContain("Up to £250 they get the go-ahead; above it Hannah Okafor is asked in writing first.");
    expect(whyNot(choices, "resume")).toBe("the agent had not started this case");
  });

  test("June's statement query can be answered and closed, but not sent to a contractor", () => {
    const choices = decisionChoices(ingridQuery, null);
    expect(offered(choices)).toEqual(["reply_and_close", "close"]);
    expect(whyNot(choices, "get_contractor")).toBe("only for a repair");
  });

  test("the stranger gets only the fixed refusal or nothing, never the agent's own text", () => {
    const choices = decisionChoices(strangerRequest, null);
    expect(offered(choices)).toEqual(["refuse_and_close", "close"]);
    expect(whyNot(choices, "reply_and_close")).toBe("the agent's own text never goes to an unconfirmed address");
  });

  test("a go-ahead above the limit is never offered without the landlord's written approval", () => {
    expect(whyNot(decisionChoices(mayaAt("need_booking"), ashGrove), "resume")).toBe(
      "£290 is above the £200 limit and the landlord has not approved it in writing; only the landlord can",
    );
    const approved = decisionChoices(mayaAt("need_booking", { ...quoted, approval: { amount: 290, messageId: "msg_yes" } }), ashGrove);
    expect(approved.offered.find((choice) => choice.action === "resume")?.detail).toContain("Tell Marlowe Locks again to go ahead at £290.");
  });

  test("every contractor for the trade already asked leaves nobody to get", () => {
    const asked = mayaAt("need_quote", { ...quoted, quote: undefined });
    expect(whyNot(decisionChoices(asked, ashGrove), "get_contractor")).toBe("every contractor for locks has been asked");
  });

  test("without contacts, choices that need the landlord or contractors are not offered", () => {
    expect(whyNot(decisionChoices(leoEmergency, null), "get_contractor")).toBe("contacts could not be reached");
    expect(whyNot(decisionChoices(mayaAt("need_approval"), null), "resume")).toBe("contacts could not be reached");
  });
});

describe("transition table: carrying out the operator's decision", () => {
  test("get a contractor asks the first one for the trade at once, tells the tenant, and keeps the decision for the writer", () => {
    const step = decided(leoEmergency, decision("get_contractor", "Water is off at the stopcock; he is home all day."), harbour);
    expect(step.stage).toBe("need_quote");
    expect(step.control).toBe("agent");
    expect(step.row).toBe("decision · get contractor · Brightwater Plumbing");
    expect(purposes(step)).toEqual([`ask_quote → ${brightwater.email}`, `update_requester → ${ben.email}`]);
    expect(step.facts).toMatchObject({
      contractor: brightwater,
      triedContractors: [brightwater.email],
      operatorDecision: { action: "get_contractor", text: "Water is off at the stopcock; he is home all day." },
    });
  });

  test("reply and close writes to the requester from the decision and closes", () => {
    const step = decided(ingridQuery, decision("reply_and_close", "The £95 was the 9 March boiler call-out."), { ...harbour, senderRole: "landlord" });
    expect(step.stage).toBe("closed");
    expect(purposes(step)).toEqual([`relay_decision → ${june.email}`]);
  });

  test("the fixed refusal goes to the stranger and closes", () => {
    const step = decided(strangerRequest, decision("refuse_and_close"), { ...harbour, senderRole: null });
    expect(step.stage).toBe("closed");
    expect(purposes(step)).toEqual([`decline_data_request → ${stranger.email}`]);
  });

  test("resume sends the stage's request again: a fresh approval request to the landlord", () => {
    const step = decided(mayaAt("need_approval"), decision("resume", "Ask him again, plainly."), ashGrove);
    expect(step.stage).toBe("need_approval");
    expect(step.row).toBe("decision · resume · ask approval");
    expect(purposes(step)).toEqual([`ask_approval → ${owen.email}`]);
  });

  test("resume puts a contractor's open question to the tenant again", () => {
    const facts = { ...quoted, quote: undefined, clarification: { question: "Does the latch hold?", messageId: "m", askedOf: "requester" as const, resume: "need_quote" as const } };
    expect(purposes(decided(mayaAt("need_clarification", facts), decision("resume"), ashGrove))).toEqual([`ask_clarification → ${maya.email}`]);
  });

  test("close sends nothing and closes", () => {
    const step = decided(leoEmergency, decision("close"), harbour);
    expect(step.stage).toBe("closed");
    expect(step.emails).toEqual([]);
  });

  test("a decision that no longer fits goes back to a person without an email", () => {
    const step = decided(mayaAt("need_booking"), decision("resume"), ashGrove);
    expect(step.control).toBe("handed_over");
    expect(step.emails).toEqual([]);
    expect(step.handover).toContain("the decision could not be carried out: £290 is above the £200 limit");
  });
});
