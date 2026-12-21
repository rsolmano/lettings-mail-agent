import { expect, test } from "bun:test";
import { DEFAULT_POLICY, describePolicy, POLICY, readPolicy } from "./policy.ts";

test("without settings the policy is the agency's default rules", () => {
  expect(readPolicy({})).toEqual({ policy: DEFAULT_POLICY, problems: [] });
  expect(POLICY).toEqual(DEFAULT_POLICY);
});

test("reads the agency name, reply windows, reminder share and limit cap from the environment", () => {
  const { policy, problems } = readPolicy({
    AGENCY_NAME: " Quayside Lettings ",
    REPLY_HOURS_URGENT: "2",
    REMIND_AFTER_SHARE: "0",
    APPROVAL_LIMIT_CAP: "150",
    FOR_A_PERSON_KINDS: "complaint, repair",
    EMERGENCY_IF_AT_LEAST: "0.2",
    CASES_AT_ONCE: "5",
  });
  expect(problems).toEqual([]);
  expect(policy).toEqual({
    ...DEFAULT_POLICY,
    agencyName: "Quayside Lettings",
    replyWindowHours: { emergency: 1, urgent: 2, routine: 24 },
    remindAfterShare: 0,
    approvalLimitCap: 150,
    forAPersonKinds: ["complaint", "repair"],
    emergencyIfAtLeast: 0.2,
    casesAtOnce: 5,
  });
});

test("none sends no kind of case to a person by its kind alone", () => {
  expect(readPolicy({ FOR_A_PERSON_KINDS: "none" }).policy.forAPersonKinds).toEqual([]);
});

test("names every setting it cannot use and keeps the default for it", () => {
  const { policy, problems } = readPolicy({
    REPLY_HOURS_ROUTINE: "0",
    REMIND_AFTER_SHARE: "1",
    APPROVAL_LIMIT_CAP: "-5",
    FOR_A_PERSON_KINDS: "complaint, pets",
    SENDERS_AT_ONCE: "2.5",
  });
  expect(policy).toEqual(DEFAULT_POLICY);
  expect(problems).toHaveLength(5);
  expect(problems.join(" ")).toContain("REPLY_HOURS_ROUTINE must be a positive number of hours");
  expect(problems.join(" ")).toContain("FOR_A_PERSON_KINDS names unknown case kinds (pets)");
});

test("describes the effective policy in one line for the start-up log", () => {
  expect(describePolicy(DEFAULT_POLICY)).toContain("reply within 1 h / 4 h / 24 h");
  expect(describePolicy({ ...DEFAULT_POLICY, remindAfterShare: 0, approvalLimitCap: 0 })).toContain("no reminders · approval limit capped at £0");
});
