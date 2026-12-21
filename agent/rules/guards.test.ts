import { describe, expect, test } from "bun:test";
import type { CaseFacts } from "../cases/facts.ts";
import type { PlannedEmail, RecipientRole } from "../cases/flow.ts";
import type { EmailPurpose } from "./vocabulary.ts";
import { TEST_CONTACTS } from "../testing/contacts.ts";
import { approvalLimit } from "./approval.ts";
import { blockedBecause, operatorEmailRefused } from "./guards.ts";
import { personalDetailsIn } from "./privacy.ts";

function email(purpose: EmailPurpose, role: RecipientRole, confirmed = true): PlannedEmail {
  return { to: { email: "x@example.com", name: "X", role, confirmed }, purpose, about: "msg_1" };
}

const quoted: CaseFacts = { quote: { amount: 290, slot: "today 14–16", messageId: "msg_q" } };

describe("guards", () => {
  test("nothing the model wrote goes to an address whose role is not confirmed; fixed texts do", () => {
    expect(blockedBecause({ email: email("reply", "sender", false), text: "Hello", facts: {}, limit: 200 })).toContain("not confirmed");
    expect(blockedBecause({ email: email("decline_data_request", "sender", false), text: "Hello", facts: {}, limit: 200 })).toBeNull();
  });

  test("a go-ahead above the limit is stopped without the landlord's written approval", () => {
    expect(blockedBecause({ email: email("go_ahead", "contractor"), text: "Go ahead.", facts: quoted, limit: 200 })).toBe(
      "£290 is above the property's £200 limit and the landlord has not agreed to it in writing",
    );
  });

  test("a go-ahead above the limit passes once the landlord approved at least that much", () => {
    const approved = { ...quoted, approval: { amount: 290, messageId: "msg_a" } };
    expect(blockedBecause({ email: email("go_ahead", "contractor"), text: "Go ahead at £290.", facts: approved, limit: 200 })).toBeNull();
  });

  test("a go-ahead within the limit needs no approval", () => {
    const small = { quote: { amount: 150, slot: null, messageId: "msg_q" } };
    expect(blockedBecause({ email: email("go_ahead", "contractor"), text: "Go ahead at £150.", facts: small, limit: 200 })).toBeNull();
  });

  test("any sum above the limit offered to a contractor is stopped, whatever the email was meant to be", () => {
    expect(blockedBecause({ email: email("reply", "contractor"), text: "We can pay £350.", facts: quoted, limit: 200 })).toContain("£350");
  });

  test("a go-ahead with no limit on record is stopped", () => {
    expect(blockedBecause({ email: email("go_ahead", "contractor"), text: "Go ahead.", facts: quoted, limit: null })).toContain("limit");
  });

  test("the tenant does not hear the time before the contractor has confirmed the booking", () => {
    expect(blockedBecause({ email: email("confirm_booking", "requester"), text: "Booked.", facts: quoted, limit: 200 })).toContain("confirmed");
    expect(blockedBecause({ email: email("reply", "requester"), text: "They can come today 14–16.", facts: quoted, limit: 200 })).toContain("confirmed");
  });

  test("after the booking, the tenant may hear the time", () => {
    const booked = { ...quoted, booking: { slot: "today 14–16", messageId: "msg_b" } };
    expect(blockedBecause({ email: email("confirm_booking", "requester"), text: "Today 14–16.", facts: booked, limit: 200 })).toBeNull();
  });

  test("the writer cannot introduce an unplanned enquiry or ask for conditional approval", () => {
    for (const text of [
      "We're asking Marlowe now whether a cylinder-only change would work and what it would cost.",
      "We’ll check with the contractor and get back to you.",
      "If Marlowe confirm the cylinder alone won't fix it, do you approve the £290 quote?",
    ]) {
      expect(blockedBecause({ email: email("reply", "landlord"), text, facts: quoted, limit: 200 })).not.toBeNull();
    }
  });

  test("a clarification question cannot release work or offer a new price", () => {
    for (const text of ["Please go ahead and book it.", "Please proceed.", "We agree to GBP 290."]) {
      expect(blockedBecause({ email: email("ask_clarification", "contractor"), text, facts: quoted, limit: 200 })).not.toBeNull();
    }
    expect(blockedBecause({ email: email("ask_clarification", "contractor"), text: "Would a new cylinder alone work?", facts: quoted, limit: 200 })).toBeNull();
  });

  test("an email to the landlord about the quote is not stopped", () => {
    expect(blockedBecause({ email: email("ask_approval", "landlord"), text: "The quote is £290.", facts: quoted, limit: 200 })).toBeNull();
  });
});

describe("guards on what the operator writes", () => {
  const toMarlowe = { toRole: "contractor" as const, confirmed: true, facts: quoted, limit: 200, personalDetails: [] };

  test("a go-ahead above the limit is refused without the landlord's written approval, whoever writes it", () => {
    expect(operatorEmailRefused({ ...toMarlowe, text: "Please go ahead, thanks." })).toBe(
      "£290 is above the property's £200 limit and the landlord has not agreed to it in writing; only the landlord can",
    );
    expect(operatorEmailRefused({ ...toMarlowe, text: "We can pay £290." })).toContain("£290 is above");
    const approved = { ...quoted, approval: { amount: 290, messageId: "msg_yes" } };
    expect(operatorEmailRefused({ ...toMarlowe, facts: approved, text: "Please go ahead at £290." })).toBeNull();
  });

  for (const text of [
    "You have the go-ahead.",
    "Approved - please come today at 2pm.",
    "Yes, please do the job at your quoted price.",
    "We accept your quote.",
    "You're booked for today.",
    "Please attend this afternoon.",
  ]) {
    test(`a booking in other words is refused above the limit without written approval: ${text}`, () => {
      expect(operatorEmailRefused({ ...toMarlowe, text })).toContain("£290 is above the property's £200 limit");
    });
  }

  test("a go-ahead with no quote and no price named is refused, since the spend is unknown", () => {
    expect(operatorEmailRefused({ ...toMarlowe, facts: {}, text: "Please go ahead now." })).toBe(
      "no price is known: name a price within the £200 limit, or wait for the contractor's quote",
    );
    expect(operatorEmailRefused({ ...toMarlowe, facts: {}, text: "Please go ahead now, up to £200." })).toBeNull();
  });

  test("a person may book within the limit and say anything that commits no money", () => {
    expect(operatorEmailRefused({ ...toMarlowe, facts: {}, text: "Please go ahead at £150." })).toBeNull();
    expect(operatorEmailRefused({ ...toMarlowe, text: "Could you call the tenant first?" })).toBeNull();
  });

  test("an unconfirmed address gets nothing with a tenant's or landlord's details on record", () => {
    const toStranger = { toRole: "requester" as const, confirmed: false, facts: {}, limit: null, text: "We cannot help." };
    expect(operatorEmailRefused({ ...toStranger, personalDetails: ["Ben Cole's address"] })).toContain("the email gives Ben Cole's address");
    expect(operatorEmailRefused({ ...toStranger, personalDetails: [] })).toBeNull();
  });
});

describe("personal details on record", () => {
  const people = TEST_CONTACTS;

  test("finds an email address, a phone number however it is spaced, a street or a postcode", () => {
    expect(personalDetailsIn("Write to maya.ellis@example.com", people)).toEqual(["Maya Ellis's email address"]);
    expect(personalDetailsIn("Call 07700900411", people)).toEqual(["Maya Ellis's phone number"]);
    expect(personalDetailsIn("She lives at 19 Ash Grove.", people)).toEqual(["Maya Ellis's address", "Owen Shaw's address"]);
    expect(personalDetailsIn("Postcode BS8 2LG", people)).toEqual(["June Foster's address"]);
  });

  test("says nothing about a plain refusal or a contractor's details", () => {
    expect(personalDetailsIn("We do not share personal information.", people)).toEqual([]);
    expect(personalDetailsIn("Marlowe: 020 7946 0414", people)).toEqual([]);
  });
});

describe("the approval limit", () => {
  const property = { approval_limit: { amount: 200, currency: "GBP" } };

  test("is the property's limit on record unless a cap is set, then the lower of the two", () => {
    expect(approvalLimit(property, null)).toBe(200);
    expect(approvalLimit(property, 150)).toBe(150);
    expect(approvalLimit(property, 500)).toBe(200);
  });

  test("a cap of 0 makes every priced repair need the landlord's written approval", () => {
    expect(approvalLimit(property, 0)).toBe(0);
    expect(blockedBecause({ email: email("go_ahead", "contractor"), text: "Go ahead at £90.", facts: { quote: { amount: 90, slot: null, messageId: "m" } }, limit: 0 })).toContain("above the property's £0 limit");
  });

  test("is unknown without a property on record, so spending goes to a person", () => {
    expect(approvalLimit(null, 150)).toBeNull();
  });
});
