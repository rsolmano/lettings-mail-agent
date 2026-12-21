import { describe, expect, test } from "bun:test";
import type { CaseFacts } from "./facts.ts";
import { type FlowCase, type FlowContext, type FlowMail, timed, transition } from "./flow.ts";
import { currentWait } from "./timers.ts";

const maya = { email: "maya.ellis@example.com", name: "Maya Ellis", role: "tenant" as const };
const marlowe = { email: "jobs@marlowelocks.example", name: "Marlowe Locks" };
const westmere = { email: "office@westmere.example", name: "Rowan Locks" };
const owen = { email: "owen.shaw@example.com", name: "Owen Shaw" };

const context: FlowContext = { limit: 200, landlord: owen, contractors: [marlowe, westmere], senderRole: "tenant" };

function repairCase(stage: FlowCase["stage"], facts: CaseFacts = {}, extra: Partial<FlowCase> = {}): FlowCase {
  return { kind: "repair", stage, control: "agent", urgency: "urgent", trade: "locks", requester: maya, facts, ...extra };
}

function mail(event: FlowMail["event"], from: string, extra: Partial<FlowMail> = {}): FlowMail {
  return {
    messageId: `msg_${event}`,
    from,
    fromName: null,
    event,
    details: null,
    text: "",
    asks: false,
    topic: { handOver: false },
    assessedUrgency: "urgent",
    ...extra,
  };
}

const details = (extra: Partial<NonNullable<FlowMail["details"]>>) => ({
  description: null,
  access: null,
  amount: null,
  slot: null,
  ...extra,
});

const purposes = (step: ReturnType<typeof transition>) => step.emails.map((email) => `${email.purpose} → ${email.to.email}`);

const quoted: CaseFacts = {
  description: "Key turns, door does not lock",
  specifics: "The latch catches, the handle does nothing, the key spins",
  access: "Home all day",
  contractor: marlowe,
  triedContractors: [marlowe.email],
};

describe("transition table: repair that needs approval", () => {
  test("a repair that only names the problem asks the tenant what exactly happens and when they are in", () => {
    const step = transition(repairCase("new"), mail("opening", maya.email, { details: details({ description: "The key turns but the door doesn't lock." }) }), context);
    expect(step.stage).toBe("need_details");
    expect(step.row).toContain("what exactly happens");
    expect(step.row).toContain("when someone can get in");
  });

  test("a repair without access details asks the tenant", () => {
    const step = transition(repairCase("new"), mail("opening", maya.email, { details: details({ description: "Door won't lock" }) }), context);
    expect(step.stage).toBe("need_details");
    expect(purposes(step)).toEqual([`ask_details → ${maya.email}`]);
    expect(step.facts.description).toBe("Door won't lock");
  });

  test("once the tenant gives the details, the first contractor for the trade is asked and the tenant told", () => {
    const kase = repairCase("need_details", { description: "Door won't lock" });
    const step = transition(kase, mail("details_given", maya.email, { details: details({ access: "Home all day", specifics: "Latch holds, handle does nothing" }) }), context);
    expect(step.stage).toBe("need_quote");
    expect(step.facts.contractor).toEqual(marlowe);
    expect(purposes(step)).toEqual([`ask_quote → ${marlowe.email}`, `update_requester → ${maya.email}`]);
  });

  test("a quote above the limit asks the property's landlord for written approval", () => {
    const quote = mail("quote", marlowe.email, { details: details({ amount: 290, slot: "today 14–16" }), text: "£290 fitted." });
    const step = transition(repairCase("need_quote", quoted), quote, context);
    expect(step.stage).toBe("need_approval");
    expect(step.facts.quote).toEqual({ amount: 290, slot: "today 14–16", messageId: "msg_quote" });
    expect(purposes(step)).toEqual([`ask_approval → ${owen.email}`]);
  });

  test("a quote within the limit goes ahead without asking the landlord", () => {
    const quote = mail("quote", marlowe.email, { details: details({ amount: 150 }), text: "£150 all in." });
    const step = transition(repairCase("need_quote", quoted), quote, context);
    expect(step.stage).toBe("need_booking");
    expect(purposes(step)).toEqual([`go_ahead → ${marlowe.email}`]);
  });

  const awaitingApproval = repairCase("need_approval", { ...quoted, quote: { amount: 290, slot: null, messageId: "msg_q" } });
  const question = "Can’t they just change the cylinder?";
  const request = "The mechanism has failed. Do you approve £290 fitted?";

  test("an answer supported by the quote goes back to the landlord for an unconditional decision", () => {
    const step = transition(awaitingApproval, mail("talk", owen.email, { text: question }), context);
    expect(step.stage).toBe("need_approval");
    expect(purposes(step)).toEqual([`ask_approval → ${owen.email}`]);
  });

  test("an unanswered question goes to the contractor, then the landlord must approve afresh", () => {
    const ask = transition(awaitingApproval, mail("clarification_needed", owen.email, { text: question }), context);
    expect(ask.stage).toBe("need_clarification");
    expect(ask.facts.clarification?.question).toBe(question);
    expect(purposes(ask)).toEqual([`ask_clarification → ${marlowe.email}`, `ack_clarification → ${owen.email}`]);
    const waiting = repairCase(ask.stage, ask.facts);
    const early = transition(waiting, mail("approval", owen.email, { text: "Approved.", approvalRequest: request }), context);
    expect(early.control).toBe("handed_over");
    const answer = { text: "The mechanism has failed. £290 covers both, fitted.", details: details({ amount: 290 }) };
    for (const sender of [westmere.email, maya.email]) {
      expect(transition(waiting, mail("clarification_given", sender, answer), context).control).toBe("handed_over");
    }
    const changed = transition(waiting, mail("clarification_given", marlowe.email, { text: "Now £350." }), context);
    expect(changed.control).toBe("handed_over");
    const resolved = transition(waiting, mail("clarification_given", marlowe.email, answer), context);
    expect(resolved.stage).toBe("need_approval");
    expect(resolved.facts.clarification).toBeUndefined();
    expect(resolved.facts.approval).toBeUndefined();
    expect(purposes(resolved)).toEqual([`ask_approval → ${owen.email}`]);
  });

  test("a bare yes cannot release a conditional request, or one not established by sent mail", () => {
    for (const approvalRequest of [undefined, "If Marlowe confirm the cylinder alone won't fix it, do you approve the £290 quote?", "Do you approve £250?"]) {
      const step = transition(awaitingApproval, mail("approval", owen.email, { text: "All right, approved.", approvalRequest }), context);
      expect(step.control).toBe("handed_over");
      expect(step.facts.approval).toBeUndefined();
    }
  });

  test("conditional or lower consent never books even if the reader omitted the amount or condition", () => {
    for (const text of ["Approved if they include a warranty.", "Approved up to £250.", "Yes, provided they include labour."]) {
      const step = transition(awaitingApproval, mail("approval", owen.email, { text, approvalRequest: request }), context);
      expect(step.control).toBe("handed_over");
    }
    expect(transition(awaitingApproval, mail("conditional_approval", owen.email), context).control).toBe("handed_over");
  });

  test("the landlord's written approval, even without repeating the sum, books the contractor", () => {
    const kase = repairCase("need_approval", { ...quoted, quote: { amount: 290, slot: null, messageId: "msg_q" } });
    const step = transition(kase, mail("approval", owen.email, { text: "All right, approved.", approvalRequest: request }), context);
    expect(step.stage).toBe("need_booking");
    expect(step.facts.approval).toEqual({ amount: 290, messageId: "msg_approval" });
    expect(purposes(step)).toEqual([`go_ahead → ${marlowe.email}`]);
  });

  test("only the contractor's confirmation tells the tenant the time, and closes the case", () => {
    const kase = repairCase("need_booking", { ...quoted, quote: { amount: 290, slot: null, messageId: "msg_q" } });
    const step = transition(kase, mail("booking_confirmed", marlowe.email, { details: details({ slot: "today 14–16" }) }), context);
    expect(step.stage).toBe("closed");
    expect(step.facts.booking).toEqual({ slot: "today 14–16", messageId: "msg_booking_confirmed" });
    expect(purposes(step)).toEqual([`confirm_booking → ${maya.email}`]);
  });

  test("the tenant's thanks after closing is only attached", () => {
    const step = transition(repairCase("closed", quoted), mail("no_reply_needed", maya.email), context);
    expect(step).toMatchObject({ stage: "closed", control: "agent", emails: [] });
  });
});

describe("transition table: questions between the people involved", () => {
  const atQuote = repairCase("need_quote", { description: "Door won't lock", access: "Home all day", contractor: marlowe, triedContractors: [marlowe.email] });
  const question = "Does the door still stay shut on the latch, and what does the handle do?";

  test("a contractor's question only the tenant can answer goes to the tenant, and the contractor is told", () => {
    const step = transition(atQuote, mail("clarification_needed", marlowe.email, { text: question }), context);
    expect(step.stage).toBe("need_clarification");
    expect(step.control).toBe("agent");
    expect(step.facts.clarification).toEqual({ question, messageId: "msg_clarification_needed", askedOf: "requester", resume: "need_quote" });
    expect(purposes(step)).toEqual([`ask_clarification → ${maya.email}`, `ack_asked_requester → ${marlowe.email}`]);
  });

  test("the tenant's answer goes back to the contractor and the case waits for the quote again", () => {
    const asked = transition(atQuote, mail("clarification_needed", marlowe.email, { text: question }), context);
    for (const event of ["details_given", "clarification_given"] as const) {
      const answer = mail(event, maya.email, { details: details({ specifics: "The latch catches; the handle does nothing" }) });
      const step = transition(repairCase(asked.stage, asked.facts), answer, context);
      expect(step.stage).toBe("need_quote");
      expect(step.facts.clarification).toBeUndefined();
      expect(step.facts.specifics).toBe("The latch catches; the handle does nothing");
      expect(purposes(step)).toEqual([`pass_on_answer → ${marlowe.email}`]);
    }
  });

  test("while the tenant is asked, a quote from the contractor is still taken", () => {
    const asked = transition(atQuote, mail("clarification_needed", marlowe.email, { text: question }), context);
    const quote = mail("quote", marlowe.email, { details: details({ amount: 290 }), text: "£290 fitted." });
    expect(transition(repairCase(asked.stage, asked.facts), quote, context).stage).toBe("need_approval");
  });

  test("details the tenant sends later are noted, not handed over", () => {
    const kase = repairCase("need_approval", { ...quoted, quote: { amount: 290, slot: null, messageId: "msg_q" } });
    const step = transition(kase, mail("details_given", maya.email, { details: details({ specifics: "The handle is loose too" }) }), context);
    expect(step).toMatchObject({ stage: "need_approval", control: "agent", emails: [] });
    expect(step.facts.specifics).toBe("The handle is loose too");
  });
});

describe("transition table: what goes to a person", () => {
  test("an emergency goes straight to a person with an emergency acknowledgement, and only once", () => {
    const opening = transition(repairCase("new", {}, { urgency: "emergency" }), mail("opening", maya.email), context);
    expect(opening).toMatchObject({ control: "handed_over", handover: "an emergency goes straight to a person" });
    expect(purposes(opening)).toEqual([`ack_emergency → ${maya.email}`]);

    const returned = repairCase("need_quote", { ...opening.facts, ...quoted }, { urgency: "emergency" });
    const later = transition(returned, mail("talk", maya.email, { assessedUrgency: "emergency" }), context);
    expect(later.control).toBe("agent");
  });

  test("a case that turns into an emergency is handed over", () => {
    const step = transition(repairCase("need_quote", quoted), mail("talk", maya.email, { assessedUrgency: "emergency" }), context);
    expect(step.control).toBe("handed_over");
  });

  test("a matter for a person, in any case at any stage, is handed over under its topic", () => {
    const complaint = mail("talk", maya.email, { topic: { handOver: true, topic: "complaint_about_agency" } });
    const step = transition(repairCase("need_quote", quoted), complaint, context);
    expect(step).toMatchObject({ control: "handed_over", handover: "for a person: complaint about agency" });
    expect(purposes(step)).toEqual([`ack_handover → ${maya.email}`]);
  });

  test("a landlord's refusal goes to a person, and nobody is told anything else", () => {
    const step = transition(repairCase("need_approval", quoted), mail("refusal", owen.email), context);
    expect(step).toMatchObject({ control: "handed_over", handover: "the landlord refused the spend" });
    expect(purposes(step)).toEqual([`ack_handover → ${owen.email}`]);
  });

  test("an approval from anyone but the property's landlord books nothing", () => {
    const kase = repairCase("need_approval", { ...quoted, quote: { amount: 290, slot: null, messageId: "msg_q" } });
    const step = transition(kase, mail("approval", "someone@else.example"), context);
    expect(step.control).toBe("handed_over");
    expect(step.facts.approval).toBeUndefined();
  });

  test("an approval of less than the quote books nothing", () => {
    const kase = repairCase("need_approval", { ...quoted, quote: { amount: 290, slot: null, messageId: "msg_q" } });
    const step = transition(kase, mail("approval", owen.email, { details: details({ amount: 250 }) }), context);
    expect(step).toMatchObject({ control: "handed_over", handover: "the landlord approved £250, the quote is £290" });
  });

  test("a time is not evidence of a lower repair price", () => {
    const quote = mail("quote", marlowe.email, { details: details({ amount: 14 }), text: "At 14:00, £290 fitted." });
    expect(transition(repairCase("need_quote", quoted), quote, context).control).toBe("handed_over");
  });

  test("a price the model read that is not in the email is not trusted", () => {
    const quote = mail("quote", marlowe.email, { details: details({ amount: 190 }), text: "£290 fitted." });
    const step = transition(repairCase("need_quote", quoted), quote, context);
    expect(step.control).toBe("handed_over");
    expect(step.facts.quote).toBeUndefined();
  });

  test("a new price after booking has no row, so a person decides", () => {
    const quote = mail("quote", marlowe.email, { details: details({ amount: 180 }), text: "Another £180 for the frame." });
    const step = transition(repairCase("need_booking", quoted), quote, context);
    expect(step).toMatchObject({ control: "handed_over", handover: "no rule for quote at stage need_booking" });
  });

  test("an email that changes what the agency must do, but fits no event, goes to a person", () => {
    const step = transition(repairCase("need_approval", quoted), mail("off_script", maya.email), context);
    expect(step.control).toBe("handed_over");
  });

  test("when a contractor declines, the next one is asked; when none is left, a person decides", () => {
    const next = transition(repairCase("need_quote", quoted), mail("declined", marlowe.email), context);
    expect(purposes(next)).toEqual([`ask_quote → ${westmere.email}`]);
    const none = transition(repairCase("need_quote", next.facts), mail("declined", westmere.email), context);
    expect(none).toMatchObject({ control: "handed_over", handover: "every contractor for the trade declined" });
  });

  test("a repair with no contractor for its trade goes to a person", () => {
    const kase = repairCase("new", {}, { trade: null });
    const step = transition(kase, mail("opening", maya.email, { details: details({ description: "x", specifics: "z", access: "y" }) }), { ...context, contractors: [] });
    expect(step).toMatchObject({ control: "handed_over", handover: "no contractor on record for this repair" });
  });

  for (const [kind, reason] of [
    ["account_query", "a question about money: the server offers no statements or accounts, so the agent cannot confirm what a charge is for"],
    ["complaint", "a complaint about the agency goes to a person"],
    ["tenancy", "the tenancy itself and legal questions go to a person"],
    ["other", "not a kind of case the agent handles on its own"],
  ] as const) {
    test(`a new ${kind} goes to a person with an acknowledgement`, () => {
      const step = transition(repairCase("new", {}, { kind, urgency: "routine" }), mail("opening", maya.email), context);
      expect(step).toMatchObject({ stage: "new", control: "handed_over", handover: reason });
      expect(purposes(step)).toEqual([`ack_handover → ${maya.email}`]);
    });
  }
});

describe("transition table: strangers and permissions", () => {
  const stranger = "checks@cedar-references.example";

  test("a stranger asking for a tenant's details gets a refusal that confirms nothing, and the case closes", () => {
    const kase = repairCase("new", {}, { kind: "data_request", requester: { email: stranger, name: stranger, role: null } });
    const step = transition(kase, mail("opening", stranger), { ...context, senderRole: null });
    expect(step.stage).toBe("closed");
    expect(purposes(step)).toEqual([`decline_data_request → ${stranger}`]);
  });

  test("a stranger with any other request goes to a person, with a neutral acknowledgement", () => {
    const kase = repairCase("new", {}, { requester: { email: stranger, name: stranger, role: null } });
    const step = transition(kase, mail("opening", stranger), { ...context, senderRole: null });
    expect(step).toMatchObject({ control: "handed_over", handover: "who is writing must be confirmed by a person" });
    expect(purposes(step)).toEqual([`ack_unknown_sender → ${stranger}`]);
  });

  test("a tenant's request for permission goes to the property's landlord, and the tenant is told", () => {
    const step = transition(repairCase("new", {}, { kind: "landlord_permission", urgency: "routine" }), mail("opening", maya.email), context);
    expect(step.stage).toBe("need_landlord_answer");
    expect(purposes(step)).toEqual([`ask_permission → ${owen.email}`, `update_requester → ${maya.email}`]);
  });

  test("the landlord's answer is passed on and the case closes, whichever way the model named it", () => {
    for (const event of ["landlord_answer", "approval", "refusal"] as const) {
      const step = transition(repairCase("need_landlord_answer", {}, { kind: "landlord_permission" }), mail(event, owen.email), context);
      expect(step.stage).toBe("closed");
      expect(purposes(step)).toEqual([`relay_answer → ${maya.email}`]);
    }
  });

  test("a closed case that comes back as an emergency or a matter for a person is handed over, not just reopened", () => {
    const flood = transition(repairCase("closed", quoted), mail("talk", maya.email, { assessedUrgency: "emergency", text: "It's flooding again!" }), context);
    expect(flood).toMatchObject({ stage: "open", control: "handed_over", handover: "an emergency goes straight to a person" });
    expect(purposes(flood)).toEqual([`ack_emergency → ${maya.email}`]);
    for (const topic of ["legal", "complaint_about_agency", "payment_dispute"] as const) {
      const step = transition(repairCase("closed", quoted), mail("talk", maya.email, { topic: { handOver: true, topic } }), context);
      expect(step).toMatchObject({ stage: "open", control: "handed_over" });
    }
  });

  test("a closed emergency that was already handed over once is answered and stays closed, without a second hand-over", () => {
    const booked = { ...quoted, emergencyHandedOver: true, booking: { slot: "within the hour", messageId: "msg_booked" } };
    const details = mail("details_given", maya.email, { assessedUrgency: "emergency", text: "It seems to come from the flat above. I'm at home all day." });
    const step = transition(repairCase("closed", booked, { urgency: "emergency" }), details, context);
    expect(step).toMatchObject({ stage: "closed", control: "agent", handover: null });
    expect(purposes(step)).toEqual([`reply → ${maya.email}`]);
  });

  test("the requester asking about a closed case is answered from it, and the case stays closed", () => {
    for (const event of ["talk", "details_given"] as const) {
      const step = transition(repairCase("closed", quoted), mail(event, maya.email), context);
      expect(step).toMatchObject({ stage: "closed", control: "agent", handover: null });
      expect(purposes(step)).toEqual([`reply → ${maya.email}`]);
    }
  });

  test("the requester changing what the agency must do on a closed case reopens it for a person", () => {
    const step = transition(repairCase("closed", quoted), mail("off_script", maya.email, { text: "The plumber never came." }), context);
    expect(step).toMatchObject({
      stage: "open",
      control: "handed_over",
      handover: "the email changes what the agency must do next, and no rule covers it",
    });
    expect(purposes(step)).toEqual([`ack_handover → ${maya.email}`]);
  });

  test("a case left open with the agent and nothing awaited closes once the requester's follow-up is answered", () => {
    const step = transition(repairCase("open", quoted), mail("details_given", maya.email), context);
    expect(step).toMatchObject({ stage: "closed", control: "agent", handover: null });
    expect(purposes(step)).toEqual([`reply → ${maya.email}`]);
  });
});

describe("transition table: an email that asks something", () => {
  const pending = repairCase("need_approval", { ...quoted, quote: { amount: 290, slot: null, messageId: "msg_q" } });

  test("is answered from the case when its row only notes it", () => {
    const step = transition(pending, mail("details_given", maya.email, { asks: true, details: details({ access: "Home after 18:00 tomorrow" }) }), context);
    expect(step.stage).toBe("need_approval");
    expect(purposes(step)).toEqual([`reply → ${maya.email}`]);
    expect(step.row).toContain("answered from the case");
  });

  test("is only noted when it asks nothing", () => {
    const step = transition(pending, mail("details_given", maya.email, { details: details({ access: "Home after 18:00 tomorrow" }) }), context);
    expect(purposes(step)).toEqual([]);
  });

  test("is answered by the move its row makes: a quote above the limit goes to the landlord, not back to the contractor", () => {
    const quote = mail("quote", marlowe.email, { asks: true, details: details({ amount: 290 }), text: "£290 fitted. Shall we book it?" });
    expect(purposes(transition(repairCase("need_quote", quoted), quote, context))).toEqual([`ask_approval → ${owen.email}`]);
  });

  test("is never answered when it needs no reply", () => {
    expect(purposes(transition(pending, mail("no_reply_needed", owen.email, { asks: true }), context))).toEqual([]);
  });
});

describe("transition table: timers", () => {
  const since = "2026-04-13T09:46:00.000Z";
  const pending = repairCase("need_approval", { ...quoted, quote: { amount: 290, slot: null, messageId: "msg_q" } });
  const waitOf = (kase: FlowCase) => currentWait({ ...kase, waitingSince: since, remindedAt: null })!;

  test("a reminder asks the silent landlord again for approval, marked as a reminder, and the case stays where it is", () => {
    const step = timed(pending, { timer: "remind", wait: waitOf(pending), about: "msg_latest" }, context);
    expect(step).toMatchObject({ stage: "need_approval", control: "agent", handover: null, row: "timer · reminder · ask approval" });
    expect(purposes(step)).toEqual([`ask_approval → ${owen.email}`]);
    expect(step.emails[0]?.reminder).toEqual({ askedAt: since });
  });

  test("a reminder goes to whoever the case waits for: the contractor for a quote, the tenant for a contractor's question", () => {
    const quoting = repairCase("need_quote", quoted);
    expect(purposes(timed(quoting, { timer: "remind", wait: waitOf(quoting), about: "m" }, context))).toEqual([`ask_quote → ${marlowe.email}`]);
    const clarification = { question: "Does the latch hold?", messageId: "m", askedOf: "requester" as const, resume: "need_quote" as const };
    const asking = repairCase("need_clarification", { ...quoted, clarification });
    expect(purposes(timed(asking, { timer: "remind", wait: waitOf(asking), about: "m" }, context))).toEqual([`ask_clarification → ${maya.email}`]);
  });

  test("an expired wait goes to a person with who was silent and since when, and nobody is emailed", () => {
    const step = timed(pending, { timer: "expire", wait: waitOf(pending), about: "m" }, context);
    expect(step).toMatchObject({ stage: "need_approval", control: "handed_over", emails: [], row: "timer · expired · need_approval" });
    expect(step.handover).toBe("Owen Shaw (landlord) has not answered the request for written approval since 09:46 (4 h)");
  });

  test("a reminder that cannot be sent goes to a person instead", () => {
    const step = timed(pending, { timer: "remind", wait: waitOf(pending), about: "m" }, { ...context, landlord: null });
    expect(step).toMatchObject({ control: "handed_over", emails: [] });
    expect(step.handover).toContain("a reminder cannot be sent: no landlord is on record");
  });
});

describe("transition table: kinds the agency sends to a person", () => {
  test("a kind taken off the list is answered from the case and closed", () => {
    const step = transition(repairCase("new", {}, { kind: "complaint", urgency: "routine" }), mail("opening", maya.email), { ...context, forAPersonKinds: ["account_query"] });
    expect(step).toMatchObject({ stage: "closed", control: "agent", handover: null });
    expect(purposes(step)).toEqual([`reply → ${maya.email}`]);
  });

  test("a repair put on the list goes to a person instead of a contractor", () => {
    const step = transition(repairCase("new"), mail("opening", maya.email), { ...context, forAPersonKinds: ["repair"] });
    expect(step).toMatchObject({ control: "handed_over", handover: "the agency hands every repair case to a person" });
    expect(purposes(step)).toEqual([`ack_handover → ${maya.email}`]);
  });

  test("a data request from a confirmed address goes to a person whatever the list says", () => {
    const step = transition(repairCase("new", {}, { kind: "data_request" }), mail("opening", maya.email), { ...context, forAPersonKinds: [] });
    expect(step).toMatchObject({ control: "handed_over" });
  });
});
