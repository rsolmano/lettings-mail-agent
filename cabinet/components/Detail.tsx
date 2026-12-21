import { ArrowLeft, CircleAlert, RefreshCw } from "lucide-react";
import { createContext, useContext, useEffect, useState, type ComponentType, type ReactNode } from "react";
import type { ActionResult } from "../../agent/cabinet/actions.ts";
import { TopBar } from "./TopBar.tsx";
import { Alert, AlertTitle } from "./ui/alert.tsx";
import { Button } from "./ui/button.tsx";
import { Card } from "./ui/card.tsx";

const OnSuccess = createContext<(message: string) => void>(() => {});

export function Detail<T extends { serverTime: Date | null; estimatedTime?: Date | null; needsYou: number }>({ path, Page }: { path: string; Page: ComponentType<{ view: T }> }) {
  const [view, setView] = useState<T | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      const response = await fetch(new URL(`/api${path}`, location.origin), { signal: controller.signal, cache: "no-store" });
      if (!response.ok) throw new Error();
      const data = await response.json();
      setView({ ...data, serverTime: data.serverTime ? new Date(data.serverTime) : null, estimatedTime: data.estimatedTime ? new Date(data.estimatedTime) : null });
    }
    load().catch(() => {
      if (!controller.signal.aborted) setError("Couldn’t load this page. Reload to try again.");
    });
    return () => controller.abort();
  }, [path, revision]);

  function refresh(message: string) {
    setView(null);
    setNotice(message);
    setRevision((n) => n + 1);
    window.scrollTo(0, 0);
  }

  return (
    <>
      <TopBar needsYou={view?.needsYou ?? null} serverTime={view?.serverTime ?? null} estimatedTime={view?.estimatedTime} reachable={!error} paused />
      <main className="mx-auto max-w-7xl px-4 pt-5 pb-16 text-sm [overflow-wrap:anywhere] sm:px-6 sm:pt-7">
        <nav className="mb-4 flex items-center justify-between">
          <a href="/" className="text-muted-foreground hover:text-foreground flex items-center gap-2">
            <ArrowLeft size={15} /> All cases
          </a>
          <Button asChild variant="outline" size="sm">
            <a href={path}>
              <RefreshCw /> Reload
            </a>
          </Button>
        </nav>
        {notice && (
          <p role="status" className="mb-4 rounded-lg border border-green-200 bg-green-50 px-4 py-3 text-green-900">
            {notice}
          </p>
        )}
        <OnSuccess.Provider value={refresh}>{view ? <Page view={view} /> : <p role="status">{error || "Loading…"}</p>}</OnSuccess.Provider>
      </main>
    </>
  );
}

export function ActionForm({ action, children }: { action: string; children: ReactNode }) {
  const refresh = useContext(OnSuccess);
  const [error, setError] = useState("");
  return (
    <form
      method="post"
      action={action}
      onSubmit={async (event) => {
        event.preventDefault();
        const form = event.currentTarget;
        const panel = form.closest("fieldset")!;
        if (panel.disabled) return;
        const body = new FormData(form);
        panel.disabled = true;
        setError("");
        try {
          const response = await fetch(new URL(action, location.origin), { method: "POST", body, headers: { Accept: "application/json" } });
          const result: ActionResult = await response.json();
          if ("done" in result) return refresh(result.done);
          setError(result.refused);
        } catch {
          setError("Couldn’t confirm the result. Check the case before trying again.");
        }
        panel.disabled = false;
      }}
    >
      {children}
      {error && (
        <Alert
          ref={(node) => {
            node?.focus();
          }}
          tabIndex={-1}
          variant="destructive"
          className="mt-3"
        >
          <CircleAlert />
          <AlertTitle className="line-clamp-none">{error}</AlertTitle>
        </Alert>
      )}
    </form>
  );
}

export function Panel({ title, children, extra }: { title: string; children: ReactNode; extra?: ReactNode }) {
  return (
    <Card className="min-w-0 gap-0 py-0">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b px-5 py-4">
        <h2 className="text-[15px] font-semibold tracking-tight">{title}</h2>
        {extra}
      </div>
      <div className="space-y-4 p-5">{children}</div>
    </Card>
  );
}
