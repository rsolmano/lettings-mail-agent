import { Detail } from "./components/Detail.tsx";
import { HeldMailPage } from "./pages/HeldMailPage.tsx";
import { CasePage } from "./pages/CasePage.tsx";
import { TopBar } from "./components/TopBar.tsx";
import { usePath, useSearchParam } from "./location.ts";
import { CaseList } from "./pages/CaseList.tsx";
import { tabFrom } from "./pages/case-list/OtherTabs.tsx";
import { needsYouCount } from "./pages/case-list/summary.ts";
import { useCabinet } from "./use-cabinet.ts";

export function App() {
  const path = usePath();
  if (path.startsWith("/cases/")) return <Detail path={path} Page={CasePage} />;
  if (path.startsWith("/mail/")) return <Detail path={path} Page={HeldMailPage} />;
  return <Queue />;
}

function Queue() {
  const { view, reachable } = useCabinet();
  const [show, setShow] = useSearchParam("show");
  return (
    <>
      <TopBar needsYou={view ? needsYouCount(view) : null} serverTime={view?.serverTime ?? null} estimatedTime={view?.estimatedTime} reachable={reachable} />
      {view ? (
        <CaseList view={view} tab={tabFrom(show)} onTab={setShow} />
      ) : (
        <Message text={reachable ? "Loading…" : "Couldn’t reach the cabinet. Retrying."} />
      )}
    </>
  );
}

function Message({ text }: { text: string }) {
  return <p className="text-muted-foreground mx-auto max-w-7xl px-6 pt-7">{text}</p>;
}
