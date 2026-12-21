import { CountBadge } from "../../components/badges.tsx";
import type { CabinetView } from "../../../agent/cabinet/view.ts";
import { caseRows } from "./CaseRows.tsx";
import { CASE_COLUMNS, ListTable } from "./ListTable.tsx";
import { heldMailRows } from "./MailRows.tsx";
import { needsYouCount } from "./summary.ts";

export function NeedsYou({ view }: { view: CabinetView }) {
  const count = needsYouCount(view);
  return (
    <section>
      <div className="mt-8 mb-3 flex items-center justify-between">
        <h2 className="flex items-center gap-2 text-[15px] font-semibold tracking-tight">
          Needs you <CountBadge count={count} hot={count > 0} />
        </h2>
        <span className="text-muted-foreground hidden text-[13px] sm:inline">Emergencies first, then held email</span>
      </div>
      <ListTable columns={CASE_COLUMNS} empty="Nothing waits for you.">
        {[...caseRows(view.casesForYou, view), ...heldMailRows(view.unsureMail, view.serverTime)]}
      </ListTable>
    </section>
  );
}
