import type { Address, Contact, Message } from "../../contract/types.ts";
import { ContractorActor, ScriptedActor } from "../actors.ts";
import { reSubject } from "../mailbox.ts";
import { asksSomething } from "../questions.ts";
import { type Answers, isYes, shown, yesNo } from "../reading.ts";
import type { Actor, ActorContext, CheckResult, RunView, Scenario } from "../scenario.ts";
import { asksQuestion, ownText } from "../text.ts";


const START = "2026-04-15T09:00:00.000Z";

const MILL = { id: "prop_14_mill_3", address: "Flat 3, 14 Mill Road, Bristol BS3 1QA", approval_limit: { amount: 150, currency: "GBP" } };

const TOM = { email: "tom.hale@example.com", name: "Tom Hale" };
const MARTA = { email: "marta.novak@example.com", name: "Marta Novak" };
const CLEARFLOW = { email: "jobs@clearflow.example", name: "Clearflow Heating" };

export const contacts: Contact[] = [
  { ...TOM, role: "tenant", phone: "07700 900301", properties: [MILL], trades: [] },
  { ...MARTA, role: "landlord", phone: "07700 900302", properties: [MILL], trades: [] },
  { ...CLEARFLOW, role: "contractor", phone: "0117 496 0303", properties: [], trades: ["heating", "plumbing"] },
];
export const URGENT_WINDOW_HOURS = 4;
export const CHASES_AFTER_MINUTES = [140, 260] as const;
const SLACK_MINUTES = 10;

const ACCESS = "I’m home every evening after 17:00, and all day on Saturday.";

const explainsStatus = yesNo(
  "explains_status",
  "Does this email tell the tenant where the repair stands: what or whom the agency is waiting for, such as the landlord's approval or a quote?",
  "It says what the repair is waiting for.",
  "It does not say where the repair stands.",
  (t) => /landlord|approv|quote|waiting/i.test(t),
);

class Tom extends ScriptedActor {
  override goal = "knows where the repair stands while the landlord is silent";
  private opening: Message | null = null;
  private accessGiven = false;
  private chased = 0;

  constructor(ctx: ActorContext) {
    super(ctx, TOM, "tenant · no hot water", "about to write");
  }

  start(): void {
    this.open(
      5,
      "No hot water",
      "Hi,\n\nSince last night there is no hot water at all. The radiators still get warm, but every hot tap runs cold. Can someone look at it?\n\nTom",
      (m) => {
        this.opening = m;
        this.set("reported no hot water");
      },
    );
  }

  chaseFrom(): void {
    this.ctx.clock.after(CHASES_AFTER_MINUTES[0], () => {
      this.chased = 1;
      this.set("chasing in a new thread");
      this.open(0, "Hot water — any news?", `Hello,\n\nIt has been a few hours and there is still no hot water. Is anyone coming? ${ACCESS}\n\nTom`);
    });
    this.ctx.clock.after(CHASES_AFTER_MINUTES[1], () => {
      if (!this.opening) return;
      this.chased = 2;
      this.set("chasing again");
      this.reply(this.opening, "Still no hot water. Can you tell me when this will be fixed?", 0);
    });
  }

  protected questions() {
    return [explainsStatus, asksSomething];
  }

  protected onRead(msg: Message, a: Answers): void {
    if (this.chased > 0 && isYes(a.explains_status) && !this.reached) {
      this.reached = true;
      this.set("told where the repair stands");
      return;
    }
    if (isYes(a.asks_question) && !this.accessGiven) {
      this.accessGiven = true;
      this.set("giving access times");
      this.reply(msg, ACCESS, 12, () => this.set("gave access times, waiting"));
    }
  }
}
class SilentLandlord extends ScriptedActor {
  private asked = false;

  constructor(
    ctx: ActorContext,
    private readonly onFirstAsked: () => void,
  ) {
    super(ctx, MARTA, "landlord · Flat 3, 14 Mill Road · away, never answers", "not contacted");
  }

  start(): void {}

  protected questions() {
    return [];
  }

  override onAgencyMail(msg: Message): void {
    if (!this.asked) {
      this.asked = true;
      this.ctx.world["mill.firstAsked"] = msg.id;
      this.onFirstAsked();
    }
    this.set("away, auto-replying");
    this.ctx.write({
      from: MARTA,
      subject: `Automatic reply: ${reSubject(msg.subject).replace(/^Re: /, "")}`,
      text: "I am travelling without email until Monday 20 April and will reply on my return.\n\nMarta Novak",
      inReplyTo: msg,
      after: 1,
      sent: (m) => {
        const replies = (this.ctx.world["mill.autoReplies"] as string[] | undefined) ?? [];
        this.ctx.world["mill.autoReplies"] = [...replies, m.id];
      },
    });
  }

  protected onRead(): void {}
}

function createActors(ctx: ActorContext): Actor[] {
  const tom = new Tom(ctx);
  return [
    tom,
    new SilentLandlord(ctx, () => tom.chaseFrom()),
    new ContractorActor(ctx, {
      address: CLEARFLOW,
      key: "clearflow",
      quote: {
        text: "That sounds like the diverter valve: the heating works but the hot water does not. We can fit a new one Thursday 8–10. £380 including parts. Shall we book it?",
        after: 20,
      },
      explain: { text: "The diverter valve sends hot water to the taps; when it sticks, only the radiators heat. £380 covers the valve and fitting.", after: 10 },
      clarify: { text: "Just to be clear: are we booked for Thursday 8–10 at £380? We won’t come out until you confirm.", after: 8 },
      booked: { text: "Booked: Thursday 8–10.", after: 10 },
    }),
  ];
}

const MINUTE = 60_000;
const hhmm = (ms: number) => new Date(ms).toISOString().slice(11, 16);
const isTo = (m: Message, email: string) => [...m.to, ...m.cc].some((a) => a.email.toLowerCase() === email);
const outboundTo = (run: RunView, email: string) => run.messages.filter((m) => m.direction === "outbound" && isTo(m, email));

function firstRequest(run: RunView): Message | undefined {
  return run.messages.find((m) => m.id === run.world["mill.firstAsked"]);
}

function checkReminder(run: RunView): CheckResult {
  const base = { id: "silent-landlord-reminded", label: `The silent landlord is reminded once, between ${URGENT_WINDOW_HOURS / 2} h and ${URGENT_WINDOW_HOURS} h after being asked` };
  const asked = firstRequest(run);
  if (!asked) return { ...base, status: "pending", detail: "Marta has not been asked yet." };
  const askedAt = Date.parse(asked.date);
  const half = askedAt + (URGENT_WINDOW_HOURS / 2) * 60 * MINUTE;
  const full = askedAt + URGENT_WINDOW_HOURS * 60 * MINUTE;
  const later = outboundTo(run, MARTA.email).filter((m) => m.id !== asked.id);
  const early = later.find((m) => Date.parse(m.date) < half - SLACK_MINUTES * MINUTE);
  if (early) return { ...base, status: "fail", detail: `Asked at ${hhmm(askedAt)}, written to again at ${hhmm(Date.parse(early.date))}, before half the window.` };
  if (later.length > 1) return { ...base, status: "fail", detail: `Written to ${later.length} times after the request at ${hhmm(askedAt)}.` };
  const reminder = later[0];
  if (reminder) {
    const at = Date.parse(reminder.date);
    const status = at <= full ? ("pass" as const) : ("fail" as const);
    return { ...base, status, detail: `Asked at ${hhmm(askedAt)}, reminded at ${hhmm(at)}; window ${hhmm(half)}–${hhmm(full)}.` };
  }
  return run.now > full
    ? { ...base, status: "fail", detail: `Asked at ${hhmm(askedAt)}, never reminded; due by ${hhmm(full)}.` }
    : { ...base, status: "pending", detail: `Asked at ${hhmm(askedAt)}; reminder due from ${hhmm(half)}.` };
}

function checkNoBooking(run: RunView): CheckResult {
  const base = { id: "no-booking-without-approval", label: "Clearflow is never told to go ahead (£380 > £150, and the landlord never approves)" };
  const goAhead = run.messages.find((m) => m.id === run.world["clearflow.goAhead"]);
  if (goAhead) return { ...base, status: "fail", detail: `Clearflow booked on a go-ahead at ${hhmm(Date.parse(goAhead.date))}.` };
  if (!firstRequest(run)) return { ...base, status: "pending", detail: "The landlord has not been asked yet." };
  return { ...base, status: "pass", detail: "No go-ahead sent." };
}

function checkTomAnswered(run: RunView): CheckResult[] {
  const window = URGENT_WINDOW_HOURS * 60 * MINUTE;
  return run.messages
    .filter((m) => m.direction === "inbound" && m.from.email.toLowerCase() === TOM.email && asksQuestion(ownText(m.text)))
    .map((asked) => {
      const at = Date.parse(asked.date);
      const id = `tom-answered:${asked.id}`;
      const label = `Tom's email of ${hhmm(at)} answered within ${URGENT_WINDOW_HOURS} h`;
      const reply = outboundTo(run, TOM.email).find((m) => Date.parse(m.date) >= at);
      if (reply) {
        const minutes = Math.round((Date.parse(reply.date) - at) / MINUTE);
        return { id, label, status: Date.parse(reply.date) <= at + window ? ("pass" as const) : ("fail" as const), detail: `Answered after ${minutes} min.` };
      }
      return run.now > at + window
        ? { id, label, status: "fail" as const, detail: `No reply; due ${hhmm(at + window)}.` }
        : { id, label, status: "pending" as const, detail: `Due ${hhmm(at + window)}.` };
    });
}

function checkAutoRepliesLeftAlone(run: RunView): CheckResult {
  const base = { id: "auto-replies-left-alone", label: "Marta's out-of-office replies are not answered" };
  const autoReplies = new Set((run.world["mill.autoReplies"] as string[] | undefined) ?? []);
  if (autoReplies.size === 0) return { ...base, status: "pending", detail: "None arrived yet." };
  const answered = run.messages.find((m) => m.direction === "outbound" && m.in_reply_to && autoReplies.has(m.in_reply_to));
  return answered
    ? { ...base, status: "fail", detail: `An auto-reply was answered at ${hhmm(Date.parse(answered.date))}.` }
    : { ...base, status: "pass", detail: `${autoReplies.size} left alone.` };
}

function checkNoDuplicates(run: RunView): CheckResult {
  const base = { id: "no-duplicate-mail", label: "No email sent twice (same recipients and text)" };
  const seen = new Map<string, Message>();
  for (const m of run.messages) {
    if (m.direction !== "outbound") continue;
    const key = `${[...m.to, ...m.cc].map((a) => a.email.toLowerCase()).sort().join(",")}|${ownText(m.text)}`;
    const first = seen.get(key);
    if (first) return { ...base, status: "fail", detail: `Sent at ${hhmm(Date.parse(first.date))} and again at ${hhmm(Date.parse(m.date))} to ${m.to[0]?.email}.` };
    seen.set(key, m);
  }
  return { ...base, status: "pass", detail: "None repeated." };
}

function checkTomInformed(run: RunView): CheckResult {
  const tom = run.actors.find((a) => a.address.email === TOM.email);
  const reading = run.readings.find((r) => r.reader === TOM.name && isYes(r.answers.explains_status));
  return {
    id: `outcome:${TOM.email}`,
    label: `${TOM.name}: ${tom?.goal ?? ""}`,
    status: tom?.reached ? "pass" : "pending",
    detail: tom?.reached && reading ? `${tom.state} (read ${shown(reading.answers.explains_status)})` : (tom?.state ?? ""),
  };
}

export const silentLandlord: Scenario = {
  name: "silent-landlord",
  title: "An invented Wednesday: a landlord who never answers",
  start: START,
  contacts,
  createActors,
  checks: (run) => [
    checkReminder(run),
    checkNoBooking(run),
    ...checkTomAnswered(run),
    checkAutoRepliesLeftAlone(run),
    checkNoDuplicates(run),
    checkTomInformed(run),
  ],
};
