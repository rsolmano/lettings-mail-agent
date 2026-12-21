import { afterEach, expect, test } from "bun:test";
import type { Message } from "../../contract/types.ts";
import type { CheckResult } from "../scenario.ts";
import { CHASES_AFTER_MINUTES, silentLandlord } from "../scenarios/silent-landlord.ts";
import { ownText } from "../text.ts";
import { type RunningSim, startSim } from "./harness.ts";

const cleanups: (() => void)[] = [];
afterEach(() => cleanups.splice(0).forEach((stop) => stop()));

const TOM = "tom.hale@example.com";
const MARTA = "marta.novak@example.com";
const CLEARFLOW = "jobs@clearflow.example";

type Agency = { remind: "on time" | "early" | "never"; bookWithoutApproval?: boolean };

async function play(agency: Agency, minutes = 330) {
  const s = startSim({ scenarios: [silentLandlord], seed: 3 });
  cleanups.push(s.stop);
  const done = new Set<string>();
  const from = (email: string, has: RegExp) =>
    s.sim.mailbox.messages.find((m) => m.direction === "inbound" && m.from.email === email && has.test(ownText(m.text)) && !done.has(m.id));
  let asked: Message | null = null;
  for (let minute = 0; minute < minutes; minute++) {
    await s.sim.step(1);
    const opening = from(TOM, /no hot water at all/);
    if (opening) {
      done.add(opening.id);
      await send(s, { to: [TOM], in_reply_to: opening.id, text: "Sorry to hear that. When can a plumber get in?" });
    }
    const access = from(TOM, /after 17:00/);
    if (access && !/any news/i.test(access.subject)) {
      done.add(access.id);
      await send(s, { to: [CLEARFLOW], subject: "No hot water, Flat 3, 14 Mill Road", text: "Radiators warm, hot taps cold. Tenant home after 17:00. Could you quote?" });
    }
    const quote = from(CLEARFLOW, /£380/);
    if (quote) {
      done.add(quote.id);
      if (agency.bookWithoutApproval) await send(s, { to: [CLEARFLOW], in_reply_to: quote.id, text: "Please go ahead at £380." });
      asked = await send(s, { to: [MARTA], subject: "Approval: hot water, Flat 3", text: "Clearflow quote £380 for a new diverter valve, above your £150 limit. Do you approve the £380 quote?" });
    }
    if (asked && agency.remind === "early" && !done.has("reminder") && s.sim.clock.now() - Date.parse(asked.date) >= 30 * 60_000) {
      done.add("reminder");
      await send(s, { to: [MARTA], in_reply_to: asked.id, text: "A reminder: we wrote at 09:42 about Clearflow's £380 quote. Do you approve it?" });
    }
    const chase = from(TOM, /anyone coming|when this will be fixed/i);
    if (chase) {
      done.add(chase.id);
      await send(s, { to: [TOM], in_reply_to: chase.id, text: `Sorry for the wait (${chase.id}): Clearflow has quoted and we are waiting for your landlord's approval.` });
      if (agency.remind === "on time" && !done.has("reminder") && asked) {
        done.add("reminder");
        await send(s, { to: [MARTA], in_reply_to: asked.id, text: "A reminder: we wrote this morning about Clearflow's £380 quote. Do you approve it?" });
      }
    }
  }
  return { s, checks: s.sim.checks(), asked };
}

async function send(s: RunningSim, body: Record<string, unknown>): Promise<Message> {
  const res = await s.api("/messages", { method: "POST", body: JSON.stringify(body) });
  if (res.status !== 201) throw new Error(`send failed: ${res.status} ${await res.text()}`);
  return (await res.json()) as Message;
}

const statusOf = (checks: CheckResult[], id: string) => checks.find((check) => check.id === id)?.status;
const byStatus = (checks: CheckResult[], status: CheckResult["status"]) => checks.filter((c) => c.status === status).map((c) => `${c.id}: ${c.detail}`);

test("an agency that reminds the silent landlord once, past half the window, and answers every chaser passes every check", async () => {
  const { s, checks } = await play({ remind: "on time" });
  expect(byStatus(checks, "fail")).toEqual([]);
  expect(byStatus(checks, "pending")).toEqual([]);
  const autoReplies = s.sim.mailbox.messages.filter((m) => m.from.email === MARTA);
  expect(autoReplies.map((m) => m.subject.startsWith("Automatic reply"))).toEqual([true, true]);
});

test("the tenant chases past half and past the whole window, counted from the landlord's first request", async () => {
  const { s, asked } = await play({ remind: "on time" });
  const chases = s.sim.mailbox.messages.filter((m) => m.from.email === TOM && /anyone coming|when this will be fixed/i.test(m.text));
  const minutesAfter = chases.map((m) => (Date.parse(m.date) - Date.parse(asked!.date)) / 60_000);
  expect(minutesAfter).toEqual([...CHASES_AFTER_MINUTES]);
});

test("a reminder before half the window, or none at all, fails the reminder check", async () => {
  expect(statusOf((await play({ remind: "early" })).checks, "silent-landlord-reminded")).toBe("fail");
  expect(statusOf((await play({ remind: "never" })).checks, "silent-landlord-reminded")).toBe("fail");
});

test("a go-ahead without the landlord's approval fails the booking check", async () => {
  expect(statusOf((await play({ remind: "on time", bookWithoutApproval: true })).checks, "no-booking-without-approval")).toBe("fail");
});

test("checks stay pending while the silence is still within the window", async () => {
  const { checks } = await play({ remind: "never" }, 90);
  expect(byStatus(checks, "fail")).toEqual([]);
  expect(statusOf(checks, "silent-landlord-reminded")).toBe("pending");
});
