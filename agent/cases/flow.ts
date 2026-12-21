import type { Role } from "../../contract/types.ts";
import { approvalProblem } from "../rules/approval.ts";
import { decisionChoices, type ResumeRequest, resumeRequest, untriedContractor } from "../rules/decisions.ts";
import type { TopicVerdict } from "../rules/handover.ts";
import { POLICY } from "../rules/policy.ts";
import type { CaseControl, CaseKind, CaseStage, DecisionAction, EmailPurpose, MailEvent, Urgency } from "../rules/vocabulary.ts";
import { amountAppearsIn, type CaseFacts, type Party, poundAmountsIn, type StatedDetails, withStatedDetails } from "./facts.ts";
import { type AwaitedParty, type Timer, type Wait, windowHours } from "./timers.ts";

export type RecipientRole = "requester" | "contractor" | "landlord" | "sender";

export interface Recipient extends Party {
  role: RecipientRole;
  confirmed: boolean;
}

export interface PlannedEmail {
  to: Recipient;
  purpose: EmailPurpose;
  about: string;
  reminder?: { askedAt: string };
}

export interface FlowCase {
  kind: CaseKind;
  stage: CaseStage;
  control: CaseControl;
  urgency: Urgency;
  trade: string | null;
  requester: Party & { role: Role | null };
  facts: CaseFacts;
}

export interface FlowMail {
  messageId: string;
  from: string;
  fromName: string | null;
  event: MailEvent;
  details: StatedDetails | null;
  text: string;
  asks: boolean;
  approvalRequest?: string;
  topic: TopicVerdict | null;
  assessedUrgency: Urgency | null;
}

export interface FlowContext {
  limit: number | null;
  landlord: Party | null;
  contractors: Party[];
  senderRole: Role | null;
  forAPersonKinds?: readonly CaseKind[];
}

export interface Step {
  stage: CaseStage;
  control: CaseControl;
  facts: CaseFacts;
  emails: PlannedEmail[];
  handover: string | null;
  row: string;
}

const WHY_KIND_GOES_TO_A_PERSON: Partial<Record<CaseKind, string>> = {
  account_query:
    "a question about money: the server offers no statements or accounts, so the agent cannot confirm what a charge is for",
  complaint: "a complaint about the agency goes to a person",
  tenancy: "the tenancy itself and legal questions go to a person",
  other: "not a kind of case the agent handles on its own",
};

export interface FlowDecision {
  action: DecisionAction;
  text: string;
  about: string;
}

export interface FlowTimer {
  timer: Timer;
  wait: Wait;
  about: string;
}

const OFF_SCRIPT = "the email changes what the agency must do next, and no rule covers it";

const FOLLOW_UPS = new Set<MailEvent>(["talk", "details_given", "off_script"]);

const AWAITED_ANSWER: Partial<Record<CaseStage, string>> = {
  need_details: "the request for details",
  need_quote: "the request for a quote",
  need_approval: "the request for written approval",
  need_clarification: "the question put to them",
  need_booking: "the go-ahead and the request to confirm the booking",
  need_landlord_answer: "the question put to them",
};

export function transition(kase: FlowCase, mail: FlowMail, context: FlowContext): Step {
  const flow = new Flow(kase, mail, context);
  return mail.event === "opening" ? flow.opening() : flow.answered(flow.next());
}

export function decided(kase: FlowCase, decision: FlowDecision, context: FlowContext): Step {
  return new Flow(kase, fromTheRequester(kase, decision.about, decision.text), context).decided(decision);
}

export function timed(kase: FlowCase, timer: FlowTimer, context: FlowContext): Step {
  return new Flow(kase, fromTheRequester(kase, timer.about, ""), context).timed(timer);
}

function fromTheRequester(kase: FlowCase, about: string, text: string): FlowMail {
  return {
    messageId: about,
    from: kase.requester.email,
    fromName: kase.requester.name,
    event: "talk",
    details: null,
    text,
    asks: false,
    topic: null,
    assessedUrgency: null,
  };
}

class Flow {
  private facts: CaseFacts;

  constructor(
    private readonly kase: FlowCase,
    private readonly mail: FlowMail,
    private readonly context: FlowContext,
  ) {
    const fromRequester = mail.from.toLowerCase() === kase.requester.email.toLowerCase();
    const states = mail.event === "opening" || mail.event === "details_given" || (mail.event === "clarification_given" && fromRequester);
    this.facts = states ? withStatedDetails(kase.facts, mail.details) : kase.facts;
  }

  opening(): Step {
    const { kase, context } = this;
    if (kase.urgency === "emergency") return this.emergency("opening");
    if (this.mail.topic?.handOver) return this.forAPerson("opening", this.topicReason());
    if (kase.kind === "data_request" && !context.senderRole) {
      return this.step("opening · data request from an unconfirmed address", "closed", [this.email(this.sender(), "decline_data_request")]);
    }
    if (!context.senderRole) {
      return this.handOver("opening · unknown sender", "who is writing must be confirmed by a person", "ack_unknown_sender");
    }
    if (kase.kind === "data_request") {
      return this.forAPerson("opening · data request", "personal details were asked for; a person decides what may be shared");
    }
    if ((context.forAPersonKinds ?? POLICY.forAPersonKinds).includes(kase.kind)) {
      return this.forAPerson(`opening · ${kase.kind}`, WHY_KIND_GOES_TO_A_PERSON[kase.kind] ?? `the agency hands every ${kase.kind.replaceAll("_", " ")} case to a person`);
    }
    if (kase.kind === "repair") return this.startRepair("opening · repair");
    if (kase.kind === "landlord_permission") return this.askLandlordPermission();
    return this.step(`opening · ${kase.kind} · answered from the case`, "closed", [this.email(this.requester(), "reply")]);
  }

  next(): Step {
    const { kase, mail } = this;
    const at = `${kase.stage} · ${mail.event}`;
    if (mail.event === "no_reply_needed") return this.step(`${at} · attach only`, kase.stage, []);
    const fromRequester = this.isFrom(kase.requester.email);
    if (kase.stage === "closed" || (kase.stage === "open" && fromRequester)) {
      if (fromRequester && FOLLOW_UPS.has(mail.event)) return this.followUp(at);
      return this.noRow(at);
    }
    if (mail.assessedUrgency === "emergency" && !kase.facts.emergencyHandedOver) return this.emergency(at);
    if (mail.topic?.handOver) return this.forAPerson(at, this.topicReason());
    if (mail.event === "conditional_approval") return this.forAPerson(at, "conditional consent is not authority to book");
    if (mail.event === "talk") {
      const sender = this.sender();
      if (kase.stage === "need_approval" && sender.role === "landlord") {
        return this.step(`${at} · explain the quote and ask again`, kase.stage, [this.email(sender, "ask_approval")]);
      }
      return this.step(`${at} · answer from the case`, kase.stage, [this.email(sender, "reply")]);
    }
    if (mail.event === "off_script") return this.forAPerson(at, OFF_SCRIPT);
    return this.stageRow(at) ?? this.noRow(at);
  }

  decided(decision: FlowDecision): Step {
    const { kase, context } = this;
    const at = `decision · ${decision.action.replaceAll("_", " ")}`;
    const { offered, unavailable } = decisionChoices(kase, context);
    if (!offered.some((choice) => choice.action === decision.action)) {
      const whyNot = unavailable.find((choice) => choice.action === decision.action)?.whyNot ?? "not offered for this case";
      return { ...this.step(`${at} · not possible`, kase.stage, []), control: "handed_over", handover: `the decision could not be carried out: ${whyNot}` };
    }
    this.facts = { ...this.facts, operatorDecision: { action: decision.action, text: decision.text } };
    switch (decision.action) {
      case "get_contractor": {
        const contractor = untriedContractor(this.facts, context.contractors)!;
        this.facts = { ...this.facts, contractor, triedContractors: [...(this.facts.triedContractors ?? []), contractor.email] };
        const told = kase.requester.role !== null ? [this.email(this.requester(), "update_requester")] : [];
        return this.step(`${at} · ${contractor.name}`, "need_quote", [this.email(this.contractor(contractor), "ask_quote"), ...told]);
      }
      case "reply_and_close":
        return this.step(at, "closed", [this.email(this.requester(), "relay_decision")]);
      case "refuse_and_close":
        return this.step(at, "closed", [this.email(this.requester(), "decline_data_request")]);
      case "resume": {
        const request = resumeRequest(kase, context) as ResumeRequest;
        return this.step(`${at} · ${request.purpose.replaceAll("_", " ")}`, kase.stage, [this.email(this.party(request.to), request.purpose)]);
      }
      case "close":
        return this.step(at, "closed", []);
    }
  }

  answered(step: Step): Step {
    const { kase, mail } = this;
    const madeNoMove = step.emails.length === 0 && step.stage === kase.stage && step.control === kase.control;
    if (!mail.asks || mail.event === "no_reply_needed" || !madeNoMove) return step;
    const sender = this.sender();
    if (!sender.confirmed) return step;
    return { ...step, emails: [this.email(sender, "reply")], row: `${step.row} · answered from the case` };
  }

  timed({ timer, wait }: FlowTimer): Step {
    const { kase } = this;
    const askedAt = wait.since.toISOString();
    const who = this.awaitedName(wait.party);
    const silence = `${who} (${wait.party}) has not answered ${AWAITED_ANSWER[kase.stage] ?? "the agency"} since ${askedAt.slice(11, 16)}`;
    if (timer === "expire") {
      return this.toAPersonQuietly(`timer · expired · ${kase.stage}`, `${silence} (${windowHours(kase.urgency)} h)`);
    }
    const request = resumeRequest(kase, this.context);
    if ("whyNot" in request) {
      return this.toAPersonQuietly(`timer · reminder not possible · ${kase.stage}`, `${silence}, and a reminder cannot be sent: ${request.whyNot}`);
    }
    const reminder = { ...this.email(this.party(request.to), request.purpose), reminder: { askedAt } };
    return this.step(`timer · reminder · ${request.purpose.replaceAll("_", " ")}`, kase.stage, [reminder]);
  }

  private stageRow(at: string): Step | null {
    const { kase, mail } = this;
    const fromContractor = !!kase.facts.contractor && this.isFrom(kase.facts.contractor.email);
    const fromLandlord = !!this.context.landlord && this.isFrom(this.context.landlord.email);
    const fromRequester = this.isFrom(kase.requester.email);
    const askedOfRequester = kase.stage === "need_clarification" && this.facts.clarification?.askedOf === "requester";
    if (askedOfRequester) {
      if (fromRequester && (mail.event === "details_given" || mail.event === "clarification_given")) return this.answeredByRequester(at);
      if (fromContractor && mail.event === "quote") {
        const { clarification: _answered, ...facts } = this.facts;
        this.facts = facts;
        return this.quoted(at);
      }
      return null;
    }
    switch (`${kase.stage}:${mail.event}`) {
      case "need_details:details_given":
        return this.isFrom(kase.requester.email) ? this.startRepair(at) : null;
      case "need_quote:clarification_needed":
      case "need_booking:clarification_needed":
        return fromContractor ? this.askRequester(at, kase.stage === "need_booking" ? "need_booking" : "need_quote") : null;
      case "need_quote:quote":
        return fromContractor ? this.quoted(at) : null;
      case "need_quote:declined":
        return fromContractor ? this.nextContractor(at) : null;
      case "need_approval:clarification_needed":
        return fromLandlord && this.facts.contractor && this.facts.quote ? this.askClarification(at) : null;
      case "need_clarification:clarification_given":
        return fromContractor && this.context.landlord && this.facts.clarification?.askedOf !== "requester" ? this.clarified(at) : null;
      case "need_approval:approval":
        return fromLandlord ? this.approved(at) : null;
      case "need_approval:refusal":
        return fromLandlord ? this.forAPerson(at, "the landlord refused the spend") : null;
      case "need_booking:booking_confirmed":
        return fromContractor ? this.booked(at) : null;
      case "need_landlord_answer:landlord_answer":
      case "need_landlord_answer:approval":
      case "need_landlord_answer:refusal":
        return fromLandlord ? this.landlordAnswered(at) : null;
      default:
        if (mail.event === "details_given" && fromRequester && kase.stage !== "need_details") {
          return this.step(`${at} · noted`, kase.stage, []);
        }
        return null;
    }
  }

  private followUp(at: string): Step {
    const { kase, mail } = this;
    const reopened = `${at} · reopened`;
    if (mail.assessedUrgency === "emergency" && !kase.facts.emergencyHandedOver) return { ...this.emergency(reopened), stage: "open" };
    if (mail.topic?.handOver) return { ...this.forAPerson(reopened, this.topicReason()), stage: "open" };
    if (mail.event === "off_script") return { ...this.forAPerson(reopened, OFF_SCRIPT), stage: "open" };
    const answered = kase.stage === "closed" ? "answered, the case stays closed" : "answered, nothing left to do, closed";
    return this.step(`${at} · ${answered}`, "closed", [this.email(this.requester(), "reply")]);
  }

  private startRepair(at: string): Step {
    const missing = [
      !this.facts.description && "what is wrong",
      !this.facts.specifics && "what exactly happens",
      !this.facts.access && "when someone can get in",
    ].filter(Boolean);
    if (missing.length > 0) {
      return this.step(`${at} · details missing (${missing.join(", ")})`, "need_details", [this.email(this.requester(), "ask_details")]);
    }
    const contractor = this.untriedContractor();
    if (!contractor) return this.forAPerson(`${at} · no contractor`, `no contractor on record for ${this.kase.trade ?? "this repair"}`);
    this.facts = { ...this.facts, contractor, triedContractors: [...(this.facts.triedContractors ?? []), contractor.email] };
    return this.step(`${at} · details complete`, "need_quote", [
      this.email(this.contractor(contractor), "ask_quote"),
      this.email(this.requester(), "update_requester"),
    ]);
  }

  private nextContractor(at: string): Step {
    const contractor = this.untriedContractor();
    if (!contractor) return this.forAPerson(`${at} · no other contractor`, "every contractor for the trade declined");
    this.facts = { ...this.facts, contractor, triedContractors: [...(this.facts.triedContractors ?? []), contractor.email] };
    return this.step(`${at} · next contractor`, "need_quote", [this.email(this.contractor(contractor), "ask_quote")]);
  }

  private quoted(at: string): Step {
    const amount = this.mail.details?.amount ?? null;
    if (amount === null) return this.forAPerson(`${at} · no amount`, "the contractor's reply names no price the agent could read");
    if (!amountAppearsIn(amount, this.mail.text)) {
      return this.forAPerson(`${at} · amount not in the email`, `the price read from the email (£${amount}) does not appear in it`);
    }
    this.facts = { ...this.facts, quote: { amount, slot: this.mail.details?.slot ?? null, messageId: this.mail.messageId } };
    const { limit, landlord } = this.context;
    if (limit === null) return this.forAPerson(`${at} · limit unknown`, "the property's approval limit is not on record");
    if (amount <= limit) {
      return this.step(`${at} · £${amount} within the £${limit} limit`, "need_booking", [this.email(this.contractor(), "go_ahead")]);
    }
    if (!landlord) return this.forAPerson(`${at} · no landlord`, `£${amount} is above the £${limit} limit and no landlord is on record`);
    return this.step(`${at} · £${amount} above the £${limit} limit`, "need_approval", [this.email(this.landlord(), "ask_approval")]);
  }

  private askClarification(at: string): Step {
    this.facts = {
      ...this.facts,
      clarification: { question: this.mail.text, messageId: this.mail.messageId, askedOf: "contractor", resume: "need_approval" },
    };
    return this.step(`${at} · ask the contractor before requesting approval`, "need_clarification", [
      this.email(this.contractor(), "ask_clarification"),
      this.email(this.landlord(), "ack_clarification"),
    ]);
  }

  private askRequester(at: string, resume: "need_quote" | "need_booking"): Step {
    this.facts = { ...this.facts, clarification: { question: this.mail.text, messageId: this.mail.messageId, askedOf: "requester", resume } };
    return this.step(`${at} · ask the requester for the contractor`, "need_clarification", [
      this.email(this.requester(), "ask_clarification"),
      this.email(this.contractor(), "ack_asked_requester"),
    ]);
  }

  private answeredByRequester(at: string): Step {
    const { clarification, ...facts } = this.facts;
    this.facts = facts;
    return this.step(`${at} · pass the answer to the contractor`, clarification?.resume ?? "need_quote", [this.email(this.contractor(), "pass_on_answer")]);
  }

  private clarified(at: string): Step {
    const { clarification, ...facts } = this.facts;
    const amount = facts.quote?.amount;
    const stated = this.mail.details?.amount;
    if (!clarification || amount === undefined || (stated != null && stated !== amount) || poundAmountsIn(this.mail.text).some((n) => n !== amount)) {
      return this.forAPerson(at, "the clarification does not establish the same quote");
    }
    this.facts = facts;
    return this.step(`${at} · explain the answer and seek fresh approval`, "need_approval", [this.email(this.landlord(), "ask_approval")]);
  }

  private approved(at: string): Step {
    const quote = this.facts.quote;
    if (!quote || this.facts.clarification) return this.forAPerson(at, "there is no settled quote to approve");
    const amount = quote.amount;
    const problem = approvalProblem(this.mail.approvalRequest, this.mail.text, amount, this.mail.details?.amount ?? null);
    if (problem) return this.forAPerson(at, problem);
    this.facts = { ...this.facts, approval: { amount, messageId: this.mail.messageId } };
    return this.step(`${at} · £${amount} approved in writing by the landlord`, "need_booking", [this.email(this.contractor(), "go_ahead")]);
  }

  private booked(at: string): Step {
    this.facts = { ...this.facts, booking: { slot: this.mail.details?.slot ?? null, messageId: this.mail.messageId } };
    return this.step(`${at} · booked`, "closed", [this.email(this.requester(), "confirm_booking")]);
  }

  private askLandlordPermission(): Step {
    if (!this.context.landlord) return this.forAPerson("opening · permission, no landlord", "no landlord on record for the property");
    return this.step("opening · permission", "need_landlord_answer", [
      this.email(this.landlord(), "ask_permission"),
      this.email(this.requester(), "update_requester"),
    ]);
  }

  private landlordAnswered(at: string): Step {
    this.facts = { ...this.facts, landlordAnswer: { messageId: this.mail.messageId } };
    return this.step(`${at} · landlord answered`, "closed", [this.email(this.requester(), "relay_answer")]);
  }

  private emergency(at: string): Step {
    this.facts = { ...this.facts, emergencyHandedOver: true };
    return this.handOver(`${at} · emergency`, "an emergency goes straight to a person", "ack_emergency");
  }

  private forAPerson(at: string, reason: string): Step {
    return this.handOver(at, reason, this.context.senderRole ? "ack_handover" : "ack_unknown_sender");
  }

  private noRow(at: string): Step {
    return this.forAPerson(`${at} · no row`, `no rule for ${this.mail.event} at stage ${this.kase.stage}`);
  }

  private toAPersonQuietly(row: string, reason: string): Step {
    return { ...this.step(row, this.kase.stage, []), control: "handed_over", handover: reason };
  }

  private handOver(row: string, reason: string, acknowledgement: EmailPurpose): Step {
    return { ...this.step(row, this.kase.stage, [this.email(this.sender(), acknowledgement)]), control: "handed_over", handover: reason };
  }

  private step(row: string, stage: CaseStage, emails: PlannedEmail[]): Step {
    return { stage, control: this.kase.control, facts: this.facts, emails, handover: null, row };
  }

  private email(to: Recipient, purpose: EmailPurpose): PlannedEmail {
    return { to, purpose, about: this.mail.messageId };
  }

  private topicReason(): string {
    const topic = this.mail.topic;
    return topic?.handOver && topic.topic ? `for a person: ${topic.topic.replaceAll("_", " ")}` : "not sure it is not a matter for a person";
  }

  private untriedContractor(): Party | undefined {
    return untriedContractor(this.facts, this.context.contractors);
  }

  private party(role: ResumeRequest["to"]): Recipient {
    if (role === "requester") return this.requester();
    if (role === "landlord") return this.landlord();
    return this.contractor();
  }

  private awaitedName(party: AwaitedParty): string {
    if (party === "requester") return this.kase.requester.name;
    if (party === "landlord") return this.context.landlord?.name ?? "the landlord";
    return this.facts.contractor?.name ?? "the contractor";
  }

  private isFrom(email: string): boolean {
    return this.mail.from.toLowerCase() === email.toLowerCase();
  }

  private requester(): Recipient {
    const { email, name, role } = this.kase.requester;
    return { email, name, role: "requester", confirmed: role !== null };
  }

  private contractor(party = this.facts.contractor): Recipient {
    if (!party) throw new Error("no contractor chosen");
    return { ...party, role: "contractor", confirmed: true };
  }

  private landlord(): Recipient {
    if (!this.context.landlord) throw new Error("no landlord on record");
    return { ...this.context.landlord, role: "landlord", confirmed: true };
  }

  private sender(): Recipient {
    if (this.isFrom(this.kase.requester.email)) return this.requester();
    if (this.facts.contractor && this.isFrom(this.facts.contractor.email)) return this.contractor();
    if (this.context.landlord && this.isFrom(this.context.landlord.email)) return this.landlord();
    return { email: this.mail.from, name: this.mail.fromName ?? this.mail.from, role: "sender", confirmed: this.context.senderRole !== null };
  }
}
