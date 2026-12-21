import { Bot } from "lucide-react";
import type { ReactNode } from "react";
import { CountBadge } from "../../components/badges.tsx";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../../components/ui/tabs.tsx";
import type { CabinetView } from "../../../agent/cabinet/view.ts";
import { caseRows } from "./CaseRows.tsx";
import { CASE_COLUMNS, ListTable } from "./ListTable.tsx";
import { mailColumns, mailRows } from "./MailRows.tsx";

export const LIST_TABS = ["working", "closed", "not-a-case", "failed"] as const;
export type ListTab = (typeof LIST_TABS)[number];

export function tabFrom(value: string | null): ListTab {
  return LIST_TABS.find((tab) => tab === value) ?? "working";
}

interface TabSpec {
  label: string;
  icon?: ReactNode;
  count: number;
  table: ReactNode;
}

function tabSpecs(view: CabinetView): Record<ListTab, TabSpec> {
  return {
    working: {
      label: "Agent working",
      icon: <Bot />,
      count: view.working.length,
      table: <ListTable columns={CASE_COLUMNS} empty="No cases yet.">{caseRows(view.working, view)}</ListTable>,
    },
    closed: {
      label: "Closed",
      count: view.closed.length,
      table: <ListTable columns={CASE_COLUMNS} empty="No closed cases.">{caseRows(view.closed, view)}</ListTable>,
    },
    "not-a-case": {
      label: "Not a case",
      count: view.notACase.length,
      table: <ListTable columns={mailColumns("Reason")} empty="No email was set aside as not a case.">{mailRows(view.notACase)}</ListTable>,
    },
    failed: {
      label: "Could not process",
      count: view.failedMail.length,
      table: <ListTable columns={mailColumns("Last error")} empty="Every email was processed.">{mailRows(view.failedMail)}</ListTable>,
    },
  };
}

export function OtherTabs({ view, tab, onTab }: { view: CabinetView; tab: ListTab; onTab: (tab: ListTab) => void }) {
  const specs = tabSpecs(view);
  return (
    <Tabs value={tab} onValueChange={(value) => onTab(tabFrom(value))} className="gap-0">
      <div className="mt-8 mb-3 flex items-center justify-between gap-4">
        <TabsList aria-label="Other cases and mail" className="h-auto gap-0.5 p-1 max-sm:grid max-sm:w-full max-sm:grid-cols-2">
          {LIST_TABS.map((key) => (
            <TabsTrigger key={key} value={key} className="text-muted-foreground data-[state=active]:text-foreground h-7.5 px-3 text-[13px] max-sm:px-1 max-sm:text-xs max-sm:whitespace-normal">
              {specs[key].icon}
              {specs[key].label}
              <CountBadge count={specs[key].count} />
            </TabsTrigger>
          ))}
        </TabsList>
        {tab === "working" && <span className="text-muted-foreground hidden text-[13px] lg:inline">Open a case to take it over</span>}
      </div>
      {LIST_TABS.map((key) => (
        <TabsContent key={key} value={key}>
          {specs[key].table}
        </TabsContent>
      ))}
    </Tabs>
  );
}
