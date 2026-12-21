import type { ReactNode } from "react";
import { Card } from "../../components/ui/card.tsx";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../../components/ui/table.tsx";
import { cn } from "../../lib/utils.ts";

export interface Column {
  label: string;
  width?: number;
}

export const CASE_COLUMNS: Column[] = [
  { label: "Urgency", width: 128 },
  { label: "Case" },
  { label: "Who", width: 168 },
  { label: "State", width: 196 },
  { label: "Waiting for", width: 156 },
  { label: "Next due", width: 154 },
  { label: "", width: 36 },
];

export function ListTable({ columns, empty, children }: { columns: Column[]; empty: string; children: ReactNode[] }) {
  return (
    <Card className="gap-0 overflow-hidden py-0">
      <Table className="queue table-fixed [overflow-wrap:anywhere]">
        <colgroup>
          {columns.map((column, index) => (
            <col key={index} style={column.width ? { width: column.width } : undefined} />
          ))}
        </colgroup>
        <TableHeader>
          <TableRow className="hover:bg-transparent">
            {columns.map((column, index) => (
              <TableHead key={index} className="text-muted-foreground px-3 text-xs first:pl-5 last:pr-4">
                {column.label}
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {children.length > 0 ? (
            children
          ) : (
            <TableRow className="hover:bg-transparent">
              <TableCell colSpan={columns.length} className="text-muted-foreground py-6 text-center">
                {empty}
              </TableCell>
            </TableRow>
          )}
        </TableBody>
      </Table>
    </Card>
  );
}

export function Cell({ className, children }: { className?: string; children?: ReactNode }) {
  return <TableCell className={cn("px-3 py-3 align-top whitespace-normal first:pl-5 last:pr-4", className)}>{children}</TableCell>;
}

export function CellLabel({ children }: { children: ReactNode }) {
  return <div className="text-muted-foreground text-xs">{children}</div>;
}

export function RowLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a href={href} className="font-medium outline-none after:absolute after:inset-0 focus-visible:after:ring-2 focus-visible:after:ring-ring focus-visible:after:ring-inset">
      {children}
    </a>
  );
}
