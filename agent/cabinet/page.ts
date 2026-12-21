import type { WaitingOn } from "../cases/waiting.ts";
import type { CaseStage } from "../rules/vocabulary.ts";
import type { NextDue } from "./due.ts";
import { ago, capitalised, clock, document, dueClass, dueTime, escape, minutesBetween, time } from "./html.ts";
import type { CabinetView, CaseRow, MailRow } from "./view.ts";

export const REFRESH_SECONDS = 5;

const CASE_COLUMNS = ["Urgency", "Case", "Who", "State", "Waiting for", "Next due"];

export const STAGE_LABELS: Record<CaseStage, string> = {
  new: "Opened, not yet acted on",
  need_details: "Details asked",
  need_quote: "Contractor asked",
  need_approval: "Approval asked",
  need_clarification: "Clarification requested",
  need_booking: "Booking asked",
  need_landlord_answer: "Question sent on",
  open: "In conversation",
  closed: "Closed",
};

export function cabinetPage(view: CabinetView): string {
  return document(
    "Lettings Mail Agent",
    `<header><h1>Cases</h1>${clock(view.serverTime, view.estimatedTime)}</header>
  ${needsYou(view)}
  <h2>Agent working (${view.working.length})</h2>
  ${caseTable(view.working, view, "No cases yet.")}
  <h2>Closed (${view.closed.length})</h2>
  ${caseTable(view.closed, view, "None.")}
  <h2>Not a case (${view.notACase.length})</h2>
  ${mailTable(view.notACase, "Reason", "None.")}
  <h2>Could not process (${view.failedMail.length})</h2>
  ${mailTable(view.failedMail, "Last error", "None.")}`,
    REFRESH_SECONDS,
  );
}

function needsYou(view: CabinetView): string {
  const count = view.casesForYou.length + view.unsureMail.length;
  return `<h2>Needs you (${count})</h2>
  ${caseTable(view.casesForYou, view, "Nothing waits for you.")}
  ${view.unsureMail.length > 0 ? mailTable(view.unsureMail, "Same case or not?", "", true) : ""}`;
}

type Clocks = Pick<CabinetView, "serverTime" | "estimatedTime">;

function caseTable(rows: CaseRow[], clocks: Clocks, empty: string): string {
  const body = rows.length > 0 ? rows.map((row) => caseLine(row, clocks)).join("") : `<tr><td class="none" colspan="${CASE_COLUMNS.length}">${empty}</td></tr>`;
  return `<table><thead><tr>${CASE_COLUMNS.map((c) => `<th>${c}</th>`).join("")}</tr></thead><tbody>${body}</tbody></table>`;
}

function caseLine(row: CaseRow, clocks: Clocks): string {
  const threads = new Set(row.mail.map((mail) => mail.threadId)).size;
  const mail = row.mail.map((entry) => `${time(entry.date)} ${escape(entry.from)}: ${escape(entry.subject)}`).join(" · ");
  const spread = `${row.mail.length} email${row.mail.length === 1 ? "" : "s"}, ${threads} thread${threads === 1 ? "" : "s"}`;
  return `<tr>
    <td><span class="tag ${row.urgency}" title="${escape(row.urgencyWhy ?? "")}">${capitalised(row.urgency)}</span></td>
    <td><a href="/cases/${row.id}">#${row.id} ${escape(row.title)}</a><div class="mail">${mail} (${spread})</div></td>
    <td>${escape(row.who)}${row.role ? ` · ${escape(row.role)}` : " · unknown address"}</td>
    <td>${state(row)}</td>
    <td>${waitingLabel(row.waitingOn, row.role)}${waited(row, clocks.serverTime)}</td>
    <td>${nextDue(row, clocks)}</td>
  </tr>`;
}

function waited(row: CaseRow, serverTime: Date | null): string {
  if (row.control === "agent") return "";
  const minutes = minutesBetween(row.stoppedAt, serverTime);
  const fresh = row.mailSinceStop > 0 ? ` <span class="new">${row.mailSinceStop} new email${row.mailSinceStop === 1 ? "" : "s"}</span>` : "";
  return `${minutes !== null ? `, ${ago(minutes).replace(" ago", "")}` : ""}${fresh}`;
}

const DUE_LABELS: Record<NextDue["kind"], (who: string) => string> = {
  reply: (who) => `Reply to ${who}`,
  reminder: (who) => `Reminder to ${who}`,
  handover: () => "To you",
};

function nextDue(row: CaseRow, { serverTime, estimatedTime }: Clocks): string {
  const due = row.due.next;
  if (!due) return "—";
  const css = dueClass(due.at, serverTime, estimatedTime);
  const when = css === "over" ? `overdue since ${dueTime(due.at, serverTime)}` : dueTime(due.at, serverTime);
  const reminded = due.kind === "handover" && row.due.wait?.remindedAt ? `<div class="mail">reminded ${time(row.due.wait.remindedAt.toISOString())}</div>` : "";
  return `<span class="${css}">${escape(DUE_LABELS[due.kind](due.who))}, ${when}</span>${reminded}`;
}

function state(row: CaseRow): string {
  const label =
    row.control === "agent"
      ? STAGE_LABELS[row.stage]
      : row.control === "handed_over"
        ? `Handed to a person${row.handoverReason ? `: ${escape(row.handoverReason)}` : ""}`
        : "Taken over";
  return row.failed ? `${label} · <strong>the agent could not move it on</strong>` : label;
}

function mailTable(rows: MailRow[], reasonHeader: string, empty: string, linked = false): string {
  const body =
    rows.length > 0
      ? rows
          .map((row) => {
            const subject = linked ? `<a href="/mail/${encodeURIComponent(row.messageId)}">${escape(row.subject)}</a>` : escape(row.subject);
            return `<tr><td>${time(row.date)}</td><td>${escape(row.from)}</td><td>${subject}</td><td>${escape(row.why ?? "")}</td></tr>`;
          })
          .join("")
      : `<tr><td class="none" colspan="4">${empty}</td></tr>`;
  return `<table><thead><tr><th>Time</th><th>From</th><th>Subject</th><th>${reasonHeader}</th></tr></thead><tbody>${body}</tbody></table>`;
}

export function waitingLabel(waiting: WaitingOn, requesterRole: string | null): string {
  if (waiting === "requester") return requesterRole ?? "requester";
  if (waiting === "nobody") return "—";
  return waiting;
}
