import { REMIND_AFTER_SHARE, REPLY_WINDOW_HOURS } from "../rules/urgency.ts";
import type { CaseControl, CaseStage, Urgency } from "../rules/vocabulary.ts";
import type { CaseFacts } from "./facts.ts";
import { waitingOn, type WaitingOn } from "./waiting.ts";

const HOUR_MS = 3_600_000;

export type AwaitedParty = Extract<WaitingOn, "requester" | "contractor" | "landlord">;
export const AWAITED_PARTIES: readonly AwaitedParty[] = ["requester", "contractor", "landlord"];

export type Timer = "remind" | "expire";

export interface WaitingCase {
  stage: CaseStage;
  control: CaseControl;
  facts: CaseFacts;
  urgency: Urgency;
  waitingSince: string | null;
  remindedAt: string | null;
}

export interface Wait {
  party: AwaitedParty;
  since: Date;
  remindAt: Date | null;
  handOverAt: Date;
  remindedAt: Date | null;
}

export interface CaseLetter {
  id: string;
  direction: "inbound" | "outbound";
  from: string;
  to: string[];
  date: string;
  asks: boolean;
}

export interface OwedReply {
  messageId: string;
  from: string;
  date: Date;
  dueAt: Date;
}

export type DueKind = "reply" | "reminder" | "handover";

export interface Due {
  kind: DueKind;
  at: Date;
  who: string;
}

export interface WaitRecord {
  waitingSince: string | null;
  remindedAt: string | null;
}

export interface SentInStep {
  toRole: string;
  reminder?: boolean;
}

export function waitAfterStep(
  before: Pick<WaitingCase, "stage" | "waitingSince" | "remindedAt">,
  after: Pick<WaitingCase, "stage" | "control" | "facts">,
  sent: SentInStep[],
  now: string | null,
): WaitRecord {
  const party = waitingOn(after.stage, after.control, after.facts);
  if (!isAwaitedParty(party)) return { waitingSince: null, remindedAt: null };
  const askedAgain = sent.some((email) => email.toRole === party && !email.reminder);
  if (askedAgain || after.stage !== before.stage || !before.waitingSince) return { waitingSince: now, remindedAt: null };
  if (sent.some((email) => email.toRole === party && email.reminder)) return { waitingSince: before.waitingSince, remindedAt: now };
  return { waitingSince: before.waitingSince, remindedAt: before.remindedAt };
}

export function windowHours(urgency: Urgency): number {
  return REPLY_WINDOW_HOURS[urgency];
}

export function isAwaitedParty(waiting: WaitingOn): waiting is AwaitedParty {
  return (AWAITED_PARTIES as readonly string[]).includes(waiting);
}

export function currentWait(kase: WaitingCase, remindAfterShare = REMIND_AFTER_SHARE): Wait | null {
  const party = waitingOn(kase.stage, kase.control, kase.facts);
  const since = moment(kase.waitingSince);
  if (!isAwaitedParty(party) || !since) return null;
  const window = windowHours(kase.urgency) * HOUR_MS;
  const reminded = moment(kase.remindedAt);
  return {
    party,
    since,
    remindAt: remindAfterShare > 0 ? new Date(since.getTime() + window * remindAfterShare) : null,
    handOverAt: new Date(since.getTime() + window),
    remindedAt: reminded && reminded >= since ? reminded : null,
  };
}

export function dueTimer(wait: Wait | null, now: Date | null): Timer | null {
  if (!wait || !now) return null;
  if (now >= wait.handOverAt) return "expire";
  if (wait.remindAt && now >= wait.remindAt && !wait.remindedAt) return "remind";
  return null;
}

export function repliesOwed(letters: CaseLetter[], urgency: Urgency): OwedReply[] {
  const window = windowHours(urgency) * HOUR_MS;
  const sent = letters.filter((letter) => letter.direction === "outbound");
  return letters.flatMap((letter) => {
    const date = moment(letter.date);
    if (letter.direction !== "inbound" || !letter.asks || !date) return [];
    const sender = letter.from.toLowerCase();
    const answered = sent.some((reply) => {
      const replied = moment(reply.date);
      return !!replied && replied >= date && reply.to.some((to) => to.toLowerCase() === sender);
    });
    return answered ? [] : [{ messageId: letter.id, from: letter.from, date, dueAt: new Date(date.getTime() + window) }];
  });
}

export function nextDue(owed: OwedReply[], wait: Wait | null): Due | null {
  const candidates: Due[] = owed.map((reply) => ({ kind: "reply", at: reply.dueAt, who: reply.from }));
  if (wait) {
    if (wait.remindAt && !wait.remindedAt) candidates.push({ kind: "reminder", at: wait.remindAt, who: wait.party });
    candidates.push({ kind: "handover", at: wait.handOverAt, who: wait.party });
  }
  return candidates.reduce<Due | null>((nearest, due) => (!nearest || due.at < nearest.at ? due : nearest), null);
}

function moment(iso: string | null): Date | null {
  if (!iso) return null;
  const time = Date.parse(iso);
  return Number.isNaN(time) ? null : new Date(time);
}
