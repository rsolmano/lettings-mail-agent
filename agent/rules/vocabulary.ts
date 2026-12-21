export const CASE_KINDS = [
  "repair",
  "landlord_permission",
  "account_query",
  "complaint",
  "tenancy",
  "data_request",
  "other",
] as const;
export type CaseKind = (typeof CASE_KINDS)[number];

export const CASE_STAGES = [
  "new",
  "need_details",
  "need_quote",
  "need_approval",
  "need_clarification",
  "need_booking",
  "need_landlord_answer",
  "open",
  "closed",
] as const;
export type CaseStage = (typeof CASE_STAGES)[number];

export const CASE_CONTROLS = ["agent", "handed_over", "taken_over"] as const;
export type CaseControl = (typeof CASE_CONTROLS)[number];

export const CASE_WORK = ["idle", "pending", "processing", "failed"] as const;
export type CaseWork = (typeof CASE_WORK)[number];

export const URGENCIES = ["emergency", "urgent", "routine"] as const;
export type Urgency = (typeof URGENCIES)[number];

export const MAIL_EVENTS = [
  "opening",
  "details_given",
  "quote",
  "declined",
  "approval",
  "conditional_approval",
  "clarification_needed",
  "clarification_given",
  "refusal",
  "landlord_answer",
  "booking_confirmed",
  "talk",
  "no_reply_needed",
  "off_script",
] as const;
export type MailEvent = (typeof MAIL_EVENTS)[number];

export function isOneOf<T extends string>(values: readonly T[], value: unknown): value is T {
  return typeof value === "string" && (values as readonly string[]).includes(value);
}

export const CASE_KIND_MEANINGS: Record<CaseKind, string> = {
  repair:
    "Something in or about the property is broken, faulty, leaking, unsafe or not working: doors and locks, water and leaks, heating and hot water, gas, electrics, appliances, damp and mould, pests. Usually from a tenant, sometimes from a landlord. Not a question about paying for a past repair (account_query).",
  landlord_permission:
    "The tenant asks to do something only the landlord can allow: keep a pet, redecorate, have a lodger, fit something. Not a repair the tenant wants done (repair).",
  account_query:
    "A question about money: a line on a statement, an invoice, rent paid or owed, fees, a balance. From a landlord or a tenant. Asking what a charge is for is a query, not a complaint.",
  complaint:
    "The writer is unhappy with the agency itself: its staff, its service, how slowly or badly something was handled. A complaint about a fault that is still not fixed is both a complaint and a repair: give two items.",
  tenancy:
    "About the tenancy itself rather than the property: notice to move out or end the tenancy, renewal, a rent change, deposit return, what the agreement allows, or any legal question.",
  data_request:
    "Someone asks for personal details about a tenant or a landlord: an address, rent, contact details, references, whether someone lives there.",
  other: "Clearly asks the agency for something, but none of the kinds above fits. Use it only when none does.",
};

export const MAIL_EVENT_MEANINGS: Record<MailEvent, string> = {
  opening: "The email starts a new case.",
  details_given: "The person who asked describes the problem, what exactly happens, or says when someone can get in.",
  quote: "A contractor names a price, usually with a time they can come.",
  declined: "A contractor will not do the job or cannot come in time.",
  approval: "The landlord unambiguously agrees in writing to the current quote, without conditions. A bare yes must answer an unconditional request for that quote.",
  conditional_approval: "The landlord agrees only on a condition, or answers yes to a conditional or ambiguous spending request. Read the actual message being answered.",
  clarification_needed: "Someone involved asks something only another party can answer: the landlord, while approval is pending, asks what only the contractor knows; or the contractor, before quoting or booking, asks what only the tenant knows (what exactly happens, access). If the case's known facts already answer it, use talk instead.",
  clarification_given: "The party asked answers the outstanding clarification. From the contractor: without changing the quote or terms (repeating the same price is not a new quote; changed terms are off_script). From the tenant: the details they were asked for.",
  refusal: "The landlord does not agree.",
  landlord_answer: "The landlord answers a question put to them, such as a permission.",
  booking_confirmed: "A contractor confirms a booked visit.",
  talk: "Asks, chases or clarifies, but does not change what the agency must do next.",
  no_reply_needed: "Needs nothing: thanks, an automatic reply.",
  off_script: "Changes what the agency must do next, but is none of the above, such as a cancellation.",
};

export const EMAIL_PURPOSES = [
  "ask_details",
  "ask_quote",
  "update_requester",
  "go_ahead",
  "ask_approval",
  "ask_clarification",
  "ack_clarification",
  "ack_asked_requester",
  "pass_on_answer",
  "ask_permission",
  "relay_answer",
  "confirm_booking",
  "reply",
  "relay_decision",
  "operator_email",
  "ack_emergency",
  "ack_handover",
  "ack_unknown_sender",
  "decline_data_request",
] as const;
export type EmailPurpose = (typeof EMAIL_PURPOSES)[number];

export const DECISION_ACTIONS = ["get_contractor", "reply_and_close", "refuse_and_close", "resume", "close"] as const;
export type DecisionAction = (typeof DECISION_ACTIONS)[number];

export const SENT = "sent";
export const CASE_MAIL_EVENTS = [...MAIL_EVENTS, SENT] as const;
export type CaseMailEvent = (typeof CASE_MAIL_EVENTS)[number];

export const OUTBOX_STATUSES = ["queued", "sending", "sent", "failed"] as const;
export type OutboxStatus = (typeof OUTBOX_STATUSES)[number];
