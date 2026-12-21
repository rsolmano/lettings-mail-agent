import type { ReactNode } from "react";
import { HeldBadge } from "../../components/badges.tsx";
import { hhmm, minutesBetween } from "../../format.ts";
import type { MailRow } from "../../../agent/cabinet/view.ts";
import { Chevron, ListRow, SubLine, Waited } from "./CaseRows.tsx";
import { Cell, CellLabel, type Column, RowLink } from "./ListTable.tsx";

export function heldMailRows(rows: MailRow[], serverTime: Date | null): ReactNode[] {
  return rows.map((row) => (
    <ListRow key={row.messageId}>
      <Cell>
        <HeldBadge />
      </Cell>
      <Cell>
        <RowLink href={`/mail/${encodeURIComponent(row.messageId)}`}>{row.subject}</RowLink>
        {row.why && <SubLine>{row.why}</SubLine>}
      </Cell>
      <Cell className="break-words">{row.from}</Cell>
      <Cell>
        <CellLabel>Not placed</CellLabel>
        Same case or not?
      </Cell>
      <Cell>
        <CellLabel>You</CellLabel>
        <Waited minutes={minutesBetween(row.date, serverTime)} />
      </Cell>
      <Cell>—</Cell>
      <Chevron />
    </ListRow>
  ));
}

export function mailColumns(reason: string): Column[] {
  return [{ label: "Time", width: 128 }, { label: "From", width: 220 }, { label: "Subject" }, { label: reason, width: 420 }];
}

export function mailRows(rows: MailRow[]): ReactNode[] {
  return rows.map((row) => (
    <ListRow key={row.messageId}>
      <Cell className="tabular-nums">{hhmm(row.date)}</Cell>
      <Cell className="break-words">{row.from}</Cell>
      <Cell className="break-words">{row.subject}</Cell>
      <Cell className="text-muted-foreground break-words">{row.why}</Cell>
    </ListRow>
  ));
}
