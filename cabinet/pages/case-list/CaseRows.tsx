import { ChevronRight, Clock, Mail } from "lucide-react";
import type { ReactNode } from "react";
import { FailedBadge, NewMailBadge, UnconfirmedBadge, UrgencyBadge } from "../../components/badges.tsx";
import { TableRow } from "../../components/ui/table.tsx";
import { cn } from "../../lib/utils.ts";
import { capitalised, duration, minutesBetween } from "../../format.ts";
import { STAGE_LABELS, waitingForLabel } from "../../labels.ts";
import { NextDue } from "../../components/Deadlines.tsx";
import type { CabinetView, CaseRow } from "../../../agent/cabinet/view.ts";
import { Cell, CellLabel, RowLink } from "./ListTable.tsx";
import { mailSummary } from "./summary.ts";

export function caseRows(rows: CaseRow[], view: CabinetView): ReactNode[] {
  return rows.map((row) => <CaseLine key={row.id} row={row} view={view} />);
}

function CaseLine({ row, view }: { row: CaseRow; view: CabinetView }) {
  const summary = mailSummary(row.mail);
  const since = row.control === "agent" ? (row.request ? row.request.sentAt : (row.due.wait?.since ?? null)) : row.stoppedAt;
  const minutes = minutesBetween(since, view.serverTime);
  const threshold = row.urgency === "emergency" ? 0 : row.due.windowHours * 60;
  const highlight = minutes !== null && minutes >= threshold;
  return (
    <ListRow emergency={row.urgency === "emergency"}>
      <Cell>
        <UrgencyBadge urgency={row.urgency} why={row.urgencyWhy} />
      </Cell>
      <Cell>
        <RowLink href={`/cases/${row.id}`}>
          <span className="text-muted-foreground mr-1 font-normal tabular-nums">#{row.id}</span>
          {row.title}
        </RowLink>
        <SubLine>
          <span className="inline-flex items-center gap-1">
            <Mail className="size-3.5" />
            {summary.spread}
          </span>
          {summary.latest && <span>{summary.latest}</span>}
        </SubLine>
      </Cell>
      <Cell>
        <Who name={row.who} role={row.role} />
      </Cell>
      <Cell>
        <State row={row} />
      </Cell>
      <Cell>
        <CellLabel>
          {waitingForLabel(row.waitingOn, row.role)}
          {row.request && ` · ${row.request.name}`}
        </CellLabel>
        <Waited minutes={minutes} fresh={row.mailSinceStop} highlight={highlight} />
      </Cell>
      <Cell>
        <NextDue due={row.due} clocks={view} />
      </Cell>
      <Chevron />
    </ListRow>
  );
}

function State({ row }: { row: CaseRow }) {
  return (
    <>
      {row.control === "handed_over" ? (
        <>
          <CellLabel>Handed to you</CellLabel>
          {row.handoverReason && capitalised(row.handoverReason)}
        </>
      ) : row.control === "taken_over" ? (
        "Taken over by you"
      ) : row.stage === "need_approval" && row.quote !== null ? (
        <>
          Approval of £{row.quote}
          {row.limit !== null && <CellLabel>Limit £{row.limit}</CellLabel>}
        </>
      ) : row.stage === "need_booking" && row.quote !== null ? (
        `Booking requested · £${row.quote}`
      ) : (
        STAGE_LABELS[row.stage]
      )}
      {row.failed && <FailedBadge />}
    </>
  );
}

export function ListRow({ emergency = false, children }: { emergency?: boolean; children: ReactNode }) {
  return (
    <TableRow className={cn("relative hover:bg-zinc-50", emergency && "[&>td:first-child]:shadow-[inset_3px_0_0_var(--destructive)]")}>
      {children}
    </TableRow>
  );
}

export function SubLine({ children }: { children: ReactNode }) {
  return <div className="text-muted-foreground mt-0.5 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[12.5px]">{children}</div>;
}

export function Who({ name, role }: { name: string; role: string | null }) {
  return (
    <>
      <div className="truncate" title={name}>
        {name}
      </div>
      {role ? <CellLabel>{capitalised(role)}</CellLabel> : <UnconfirmedBadge />}
    </>
  );
}

export function Waited({ minutes, fresh = 0, highlight = false }: { minutes: number | null; fresh?: number; highlight?: boolean }) {
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {minutes !== null && (
        <span className={cn("inline-flex items-center gap-1.5 font-semibold tabular-nums", highlight && "text-destructive")}>
          {highlight && <span className="sr-only">Priority wait:</span>}
          <Clock className="size-3.5" />
          {duration(minutes)}
        </span>
      )}
      {fresh > 0 && <NewMailBadge count={fresh} />}
    </div>
  );
}

export function Chevron() {
  return (
    <Cell className="text-right text-zinc-400">
      <ChevronRight className="ml-auto size-4" />
    </Cell>
  );
}
