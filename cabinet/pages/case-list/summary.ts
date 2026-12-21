import { hhmm, plural } from "../../format.ts";
import type { CabinetView, CaseMail } from "../../../agent/cabinet/view.ts";

export interface MailSummary {
  spread: string;
  latest: string | null;
}

export function mailSummary(mail: CaseMail[]): MailSummary {
  const last = mail.at(-1);
  if (!last) return { spread: "No email", latest: null };
  const threads = new Set(mail.map((entry) => entry.threadId)).size;
  const spread = mail.length === 1 ? "1 email" : `${plural(mail.length, "email")} · ${plural(threads, "thread")}`;
  const latest = `${hhmm(last.date)} ${last.from}`;
  return { spread, latest: mail.length === 1 ? latest : `last ${latest}` };
}

export function needsYouCount(view: CabinetView): number {
  return view.casesForYou.length + view.unsureMail.length;
}

export function leadLine(view: CabinetView): string {
  const waiting = needsYouCount(view);
  const parts = [
    plural(view.casesForYou.length + view.working.length, "open case"),
    waiting === 0 ? "nothing waits for you" : `${waiting} ${waiting === 1 ? "thing waits" : "things wait"} for you`,
  ];
  return view.serverTime ? [dayOf(view.serverTime), ...parts].join(" · ") : parts.join(" · ");
}

function dayOf(date: Date): string {
  return date.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });
}
