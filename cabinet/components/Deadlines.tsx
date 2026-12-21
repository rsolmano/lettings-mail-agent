import type { CaseDue } from "../../agent/cabinet/due.ts";
import type { CabinetView } from "../../agent/cabinet/view.ts";
import { hhmm } from "../format.ts";
import { Panel } from "./Detail.tsx";

type Clocks = Pick<CabinetView, "serverTime" | "estimatedTime">;
type Props = { due: CaseDue; clocks: Clocks };

function when(iso: string, now: Date | null) {
  if (!now || iso.slice(0, 10) === now.toISOString().slice(0, 10)) return hhmm(iso);
  const day = new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
  return `${day} ${hhmm(iso)}`;
}

function Deadline({ at, clocks }: { at: string; clocks: Clocks }) {
  const { serverTime, estimatedTime } = clocks;
  const time = Date.parse(at);
  const overdue = serverTime && time <= serverTime.getTime();
  const estimated = estimatedTime && time <= estimatedTime.getTime();
  return (
    <time dateTime={at} className={overdue ? "font-semibold text-destructive" : estimated ? "font-medium text-amber-800" : "tabular-nums"}>
      {overdue ? "overdue since " : estimated ? "≈ " : ""}
      {when(at, serverTime)}
    </time>
  );
}

export function NextDue({ due: { next, wait }, clocks }: Props) {
  if (!next) return <>—</>;
  const label = { reply: `Reply to ${next.who}`, reminder: `Reminder to ${next.who}`, handover: "To you" }[next.kind];
  return (
    <>
      <div className="text-muted-foreground text-xs">{label}</div>
      <Deadline at={next.at} clocks={clocks} />
      {next.kind === "handover" && wait?.remindedAt && (
        <div className="text-muted-foreground text-xs">Reminded {when(wait.remindedAt, clocks.serverTime)}</div>
      )}
    </>
  );
}

export function Deadlines({ due: { wait, owed, windowHours }, clocks }: Props) {
  return (
    <Panel title="Deadlines" extra={<span className="text-muted-foreground text-xs">Reply within {windowHours} h</span>}>
      {wait && (
        <div className="space-y-1">
          <p>
            Asked {wait.name} at {when(wait.since, clocks.serverTime)}
          </p>
          <p>
            {wait.remindedAt ? `Reminder sent ${when(wait.remindedAt, clocks.serverTime)}` : wait.remindAt ? <>Reminder <Deadline at={wait.remindAt} clocks={clocks} /></> : "No reminder"}
          </p>
          <p>
            To you at <Deadline at={wait.handOverAt} clocks={clocks} /> if no reply
          </p>
        </div>
      )}
      {owed.length === 0 ? (
        <p>No replies owed.</p>
      ) : (
        owed.map((reply) => (
          <p key={reply.messageId}>
            Reply to {reply.name} ({when(reply.date, clocks.serverTime)}) · <Deadline at={reply.dueAt} clocks={clocks} />
          </p>
        ))
      )}
    </Panel>
  );
}
