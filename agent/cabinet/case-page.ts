import type { Choices } from "../rules/decisions.ts";
import type { OperatorRecipient } from "./actions.ts";
import { AGENCY_SIGNATURE } from "../rules/templates.ts";
import { URGENCIES } from "../rules/vocabulary.ts";
import type { CaseView, HeldMailView, Letter, TimelineEntry } from "./case-view.ts";
import { ago, capitalised, clock, document, dueClass, dueTime, escape, minutesBetween, time } from "./html.ts";
import { STAGE_LABELS, waitingLabel } from "./page.ts";

export interface CaseDraft {
  action?: string;
  text?: string;
  to?: string;
  email?: string;
}

export interface CasePageExtras {
  choices?: Choices | null;
  recipients?: OperatorRecipient[];
  notice?: string | null;
  refused?: string | null;
  draft?: CaseDraft;
}

export function casePage(view: CaseView, { choices = null, recipients = [], notice = null, refused = null, draft = {} }: CasePageExtras = {}): string {
  const role = view.requester.role ?? "unknown address";
  return document(
    `#${view.id} ${view.title}`,
    `<header><span><a href="/">← All cases</a> · <a href="/cases/${view.id}">reload</a></span>${clock(view.serverTime, view.estimatedTime)}</header>
  ${notice ? `<div class="notice">${escape(notice)}</div>` : ""}
  ${refused ? `<div class="refused">${escape(refused)}</div>` : ""}
  <h1><span class="tag ${view.urgency}" title="${escape(view.urgencyWhy ?? "")}">${capitalised(view.urgency)}</span> #${view.id} ${escape(view.title)}</h1>
  <div class="sub">${escape(view.requester.name)} · ${escape(role)}${view.propertyAddress ? ` · ${escape(view.propertyAddress)}` : ""}</div>
  <div class="grid">
    <main>
      ${stopped(view)}
      <h2>State</h2>
      <dl>
        <dt>Stage</dt><dd>${STAGE_LABELS[view.stage]}</dd>
        <dt>Waiting for</dt><dd>${waitingLabel(view.waitingOn, view.requester.role)}${view.due.wait ? ` · ${escape(view.due.wait.name)}, asked ${time(view.due.wait.since.toISOString())}` : ""}</dd>
        ${deadlines(view)}
        ${view.failed ? "<dt>Problem</dt><dd><strong>the agent could not move it on</strong></dd>" : ""}
      </dl>
      <h2>What the agent knows</h2>
      ${view.contextMissing ? `<p class="hint">Contacts could not be reached, so the landlord, limit and contractors are not shown.</p>` : ""}
      <dl>${view.known.map((line) => `<dt>${escape(line.label)}</dt><dd>${escape(line.value)}</dd>`).join("")}</dl>
      <h2>Mail and steps</h2>
      ${view.timeline.map(entry).join("\n")}
    </main>
    <aside class="panel">${panel(view, choices, recipients, draft)}</aside>
  </div>`,
  );
}

function deadlines(view: CaseView): string {
  const { wait, owed, windowHours } = view.due;
  const at = (moment: Date) => `<span class="${dueClass(moment, view.serverTime, view.estimatedTime)}">${dueTime(moment, view.serverTime)}</span>`;
  const lines: string[] = [];
  if (wait) {
    lines.push(`<dt>Reminder</dt><dd>${wait.remindedAt ? `sent ${time(wait.remindedAt.toISOString())}` : `due ${at(wait.remindAt)}`}</dd>`);
    lines.push(`<dt>To a person</dt><dd>at ${at(wait.handOverAt)} if ${escape(wait.name)} stays silent</dd>`);
  }
  const replies = owed.map((reply) => `${escape(reply.name)}'s email of ${time(reply.date.toISOString())}, due ${at(reply.dueAt)}`).join("<br>");
  lines.push(`<dt>Replies owed</dt><dd>${replies || "none: every email that asked something has been answered"}</dd>`);
  lines.push(
    `<dt>Window</dt><dd>${view.urgency}: reply within ${windowHours} h; a silent person is reminded at ${windowHours / 2} h and the case comes to you at ${windowHours} h (<code>rules/urgency.ts</code>)</dd>`,
  );
  return lines.join("\n        ");
}

function stopped(view: CaseView): string {
  if (view.control === "agent") return "";
  const minutes = minutesBetween(view.stoppedAt, view.serverTime);
  const since = view.mailSinceStop.length;
  const takenOver = view.control === "taken_over";
  const lead = takenOver ? "You have taken this case over; the agent sends nothing on it." : capitalised(view.handoverReason ?? "no reason recorded");
  return `<h2>${takenOver ? "Taken over" : "Why the agent stopped"}</h2>
      <div class="stopped">
        <strong>${escape(lead)}</strong>
        ${view.stoppedAt ? `<div>Since ${time(view.stoppedAt)}${minutes !== null ? `, <b>${ago(minutes)}</b>` : ""} (server time).</div>` : ""}
        ${since > 0 ? `<div><span class="new">${since} new email${since === 1 ? "" : "s"} since</span> ${view.mailSinceStop.map((letter) => `${time(letter.date)} ${escape(letter.from)}`).join(", ")}</div>` : ""}
      </div>`;
}

function panel(view: CaseView, choices: Choices | null, recipients: OperatorRecipient[], draft: CaseDraft): string {
  if (view.control === "agent") {
    if (view.stage === "closed") return `<h3>Closed</h3><p class="hint">New mail about it reopens it with the agent.</p>`;
    return `<h3>The agent is working on this case</h3><p class="hint">Nothing for you to decide.</p>${takeOverForm(view)}`;
  }
  if (view.control === "handed_over") return `${returnForm(view, choices, draft)}${takeOverForm(view)}`;
  return `${composeForm(view, recipients, draft)}
      <form method="post" action="/cases/${view.id}/close"><button type="submit" class="ghost">Close the case</button></form>
      <hr>
      ${returnForm(view, choices, draft)}`;
}

function takeOverForm(view: CaseView): string {
  return `<form method="post" action="/cases/${view.id}/take-over">
        <button type="submit" class="ghost">Take over</button>
        <p class="hint">The agent stops writing on this case; you write from here until you return or close it.</p>
      </form>`;
}

function composeForm(view: CaseView, recipients: OperatorRecipient[], draft: CaseDraft): string {
  const options = recipients
    .map((recipient) => `<option value="${escape(recipient.email)}"${draft.to === recipient.email ? " selected" : ""}>${escape(recipient.name)} · ${escape(recipient.note)}</option>`)
    .join("");
  const text = draft.email ?? `Hello,\n\n\n\n${AGENCY_SIGNATURE}`;
  return `<h3>Write as the agency</h3>
      <form method="post" action="/cases/${view.id}/send">
        <label class="label" for="email-to">To</label>
        <select id="email-to" name="to">${options}</select>
        <label class="label" for="email-text">Email</label>
        <textarea id="email-text" name="email" rows="8">${escape(text)}</textarea>
        <p class="hint">Checked by the same rules as the agent: no spend above the limit without the landlord's written yes, no personal data to an unconfirmed address.</p>
        <button type="submit">Send</button>
      </form>`;
}

function returnForm(view: CaseView, choices: Choices | null, draft: CaseDraft): string {
  const offered = (choices?.offered ?? [])
    .map(
      (choice) =>
        `<label class="opt"><input type="radio" name="action" value="${choice.action}" required${draft.action === choice.action ? " checked" : ""}><span>${escape(choice.label)}<small>${escape(choice.detail)}</small></span></label>`,
    )
    .join("");
  const unavailable = (choices?.unavailable ?? []).map((choice) => `<div class="off">${escape(choice.label)}<small>Not offered: ${escape(choice.whyNot)}.</small></div>`).join("");
  const urgencies = URGENCIES.map((urgency) => `<option value="${urgency}"${urgency === view.urgency ? " selected" : ""}>${capitalised(urgency)}</option>`).join("");
  return `<h3>${view.control === "taken_over" ? "Return to the agent" : "Your decision"}</h3>
      <form method="post" action="/cases/${view.id}/return">
        <label class="label" for="decision-text">What should happen? The agent acts on these words.</label>
        <textarea id="decision-text" name="text" placeholder="e.g. I phoned them; send a plumber now, they are home all day.">${escape(draft.text ?? "")}</textarea>
        <span class="label">Continue as</span>
        ${offered}
        ${unavailable}
        <label class="label" for="decision-urgency">Urgency</label>
        <select id="decision-urgency" name="urgency">${urgencies}</select> <span class="hint">only you can lower an emergency</span>
        <div><button type="submit">Return to the agent</button></div>
      </form>`;
}

function entry(item: TimelineEntry): string {
  if (item.type === "history") return `<div class="entry">${item.date ? `${time(item.date)} ` : ""}agent · ${escape(item.text)}</div>`;
  return letter(item);
}

function letter(item: Letter): string {
  const css = item.direction === "inbound" ? "letter" : item.direction === "outbound" ? "letter out" : "letter pending";
  const route = item.direction === "inbound" ? `<b>${escape(item.from)}</b> → agency` : `agency → <b>${escape(item.to)}</b>`;
  const thread = item.thread ? ` · thread ${item.thread}` : "";
  const fresh = item.arrivedSinceStop ? ` · <span class="new">new</span>` : "";
  return `<div class="${css}">
        <div class="meta">${time(item.date)} · ${route}${thread} · ${escape(item.label)}${fresh}</div>
        <div class="body">${escape(item.text)}</div>
      </div>`;
}

export function heldMailPage(view: HeldMailView, notice: string | null = null): string {
  const candidates = view.candidates.map((kase) => `<li>#${kase.id} <a href="/cases/${kase.id}">${escape(kase.title)}</a> · ${escape(kase.who)} · ${STAGE_LABELS[kase.stage]}</li>`).join("");
  return document(
    `Held email from ${view.from}`,
    `<header><a href="/">← All cases</a>${clock(view.serverTime)}</header>
  ${notice ? `<div class="notice">${escape(notice)}</div>` : ""}
  <h1>Same case or not?</h1>
  <div class="sub">${escape(view.from)} &lt;${escape(view.fromEmail)}&gt; · ${time(view.date)} · ${escape(view.subject)}</div>
  <div class="grid">
    <main>
      <h2>Why the agent is not sure</h2>
      <div class="stopped">${escape(view.why ?? "no reason recorded")}</div>
      <h2>The email</h2>
      <div class="letter"><div class="meta">${time(view.date)} · <b>${escape(view.from)}</b> → ${escape(view.to)}</div><div class="body">${escape(view.text)}</div></div>
      <h2>Cases it might belong to</h2>
      ${candidates ? `<ul>${candidates}</ul>` : `<p class="hint">None.</p>`}
    </main>
    <aside class="panel">${view.status === "awaiting_operator" ? resolveForms(view) : "<h3>Already resolved</h3>"}</aside>
  </div>`,
  );
}

function resolveForms(view: HeldMailView): string {
  const action = `/mail/${encodeURIComponent(view.messageId)}/resolve`;
  const button = (answer: string, label: string, hint: string, ghost = false) =>
    `<form method="post" action="${action}"><input type="hidden" name="answer" value="${escape(answer)}"><button type="submit"${ghost ? ' class="ghost"' : ""}>${escape(label)}</button><p class="hint">${escape(hint)}</p></form>`;
  return `<h3>Where does it belong?</h3>
      ${view.candidates.map((kase) => button(String(kase.id), `Belongs to #${kase.id} ${kase.title}`, `The agent takes it into this case.`)).join("")}
      ${button("new", "New case", "The agent opens a case of its own for it.", true)}
      ${button("none", "Not a case", "Listed as not a case; nothing is sent.", true)}`;
}
