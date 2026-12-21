import { CircleAlert } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "../components/ui/alert.tsx";
import { plural } from "../format.ts";
import type { CabinetView } from "../../agent/cabinet/view.ts";
import { NeedsYou } from "./case-list/NeedsYou.tsx";
import { type ListTab, OtherTabs } from "./case-list/OtherTabs.tsx";
import { leadLine } from "./case-list/summary.ts";

export function CaseList({ view, tab, onTab }: { view: CabinetView; tab: ListTab; onTab: (tab: ListTab) => void }) {
  return (
    <main className="mx-auto max-w-7xl px-6 pt-7 pb-16">
      <h1 className="text-2xl font-semibold tracking-tight">Cases</h1>
      <p className="text-muted-foreground mt-1">{leadLine(view)}</p>
      {view.failedMail.length > 0 && <FailedMailAlert count={view.failedMail.length} onShow={() => onTab("failed")} />}
      <NeedsYou view={view} />
      <OtherTabs view={view} tab={tab} onTab={onTab} />
    </main>
  );
}

function FailedMailAlert({ count, onShow }: { count: number; onShow: () => void }) {
  return (
    <Alert variant="destructive" className="mt-5 border-red-200 bg-red-50 text-red-800">
      <CircleAlert />
      <AlertTitle>{plural(count, "email")} could not be processed</AlertTitle>
      <AlertDescription className="text-red-900">
        <a
          href="?show=failed"
          className="underline underline-offset-3"
          onClick={(event) => {
            event.preventDefault();
            onShow();
          }}
        >
          See them and the last error
        </a>
      </AlertDescription>
    </Alert>
  );
}
