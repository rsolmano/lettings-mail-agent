import { POLICY } from "./policy.ts";
import type { EmailPurpose } from "./vocabulary.ts";

export const AGENCY_SIGNATURE = POLICY.agencyName;

export type TemplatePurpose = Extract<EmailPurpose, "ack_emergency" | "ack_clarification" | "ack_asked_requester" | "ack_handover" | "ack_unknown_sender" | "decline_data_request">;

export const TEMPLATE_PURPOSES: readonly TemplatePurpose[] = [
  "ack_emergency",
  "ack_clarification",
  "ack_asked_requester",
  "ack_handover",
  "ack_unknown_sender",
  "decline_data_request",
];

export function isTemplate(purpose: EmailPurpose): purpose is TemplatePurpose {
  return (TEMPLATE_PURPOSES as readonly EmailPurpose[]).includes(purpose);
}

const BODIES: Record<TemplatePurpose, string> = {
  ack_emergency:
    "Thank you for letting us know. We are treating this as an emergency and have passed it straight to a member of our team, who will be in touch shortly.",
  ack_clarification: "Thank you for your question. We need the contractor to clarify this before we ask you to approve the work. Nothing has been booked.",
  ack_asked_requester: "Thank you for your question. We have asked the tenant and will pass on the answer as soon as we have it.",
  ack_handover: "Thank you for your email. We have passed it to a member of our team, who will come back to you.",
  ack_unknown_sender: "Thank you for your email. A member of our team will come back to you.",
  decline_data_request:
    "Thank you for your email. We do not share personal information about the people we work with unless we can confirm who is asking and that they have agreed to it, so we cannot help with this request.",
};

export function templateText(purpose: TemplatePurpose, name: string | null): string {
  const personal = purpose === "ack_emergency" || purpose === "ack_handover" || purpose === "ack_clarification";
  const greeting = personal && name && !name.includes("@") ? `Hello ${name},` : "Hello,";
  return `${greeting}\n\n${BODIES[purpose]}\n\n${AGENCY_SIGNATURE}`;
}
