import { Clock, Info } from "lucide-react";
import type { HeldCandidate, HeldMailView } from "../../agent/cabinet/case-view.ts";
import { HeldBadge, UrgencyBadge } from "../components/badges.tsx";
import { ActionForm, Panel } from "../components/Detail.tsx";
import { Button } from "../components/ui/button.tsx";
import { duration, hhmm, minutesBetween } from "../format.ts";
import { STAGE_LABELS } from "../labels.ts";

export function HeldMailPage({ view }: { view: HeldMailView & { needsYou: number } }) {
  const waiting = view.status === "awaiting_operator";
  const elapsed = minutesBetween(view.date, view.serverTime);
  const path = `/mail/${encodeURIComponent(view.messageId)}/resolve`;
  return (
    <>
      <title>{`Held email · ${view.subject}`}</title>
      <div className="flex items-center gap-2 text-xs">
        <HeldBadge />
        {waiting && elapsed !== null && (
          <>
            <Clock size={14} /> Waiting {duration(elapsed)}
          </>
        )}
      </div>
      <h1 className="mt-2 mb-5 text-2xl font-semibold tracking-tight">{waiting ? "Same case or not?" : "Already resolved"}</h1>
      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_390px]">
        <div className="min-w-0 space-y-5">
          <section className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-amber-950">
            <h2 className="mb-1 font-semibold">
              <Info size={16} className="mr-2 inline" />
              Why the agent held this email
            </h2>
            {view.why ?? "No reason recorded."}
          </section>
          <Panel title={view.subject || "No subject"} extra={<time className="text-muted-foreground text-xs">{hhmm(view.date)}</time>}>
            <div>
              <strong>{view.from}</strong> {view.from !== view.fromEmail && `<${view.fromEmail}>`}{" "}
              <span className="text-muted-foreground">→ {view.to}</span>
            </div>
            <p className="border-t pt-4 leading-relaxed whitespace-pre-wrap">{view.text}</p>
          </Panel>
        </div>
        {waiting && (
          <aside className="min-w-0">
            <Panel title="Where does it belong?">
              <fieldset className="min-w-0 space-y-4 disabled:opacity-60">
                {view.candidates.map((item) => (
                  <Candidate key={item.id} item={item} path={path} />
                ))}
                {!view.candidates.length && <p className="text-muted-foreground">No matching cases suggested.</p>}
                <Resolve path={path} value="new" label="New case" hint="The agent opens a separate case." />
                <Resolve path={path} value="none" label="Not a case" hint="File this email without sending a reply." />
              </fieldset>
            </Panel>
          </aside>
        )}
      </div>
    </>
  );
}

function Candidate({ item, path }: { item: HeldCandidate; path: string }) {
  const { latest, id } = item;
  return (
    <section className="space-y-3 rounded-lg border p-3">
      <div className="flex items-start justify-between gap-2">
        <a className="font-medium underline underline-offset-2" href={`/cases/${id}`}>
          #{id} {item.title}
        </a>
        <UrgencyBadge urgency={item.urgency} why={null} />
      </div>
      <p className="text-muted-foreground text-[13px]">
        {item.who} · {STAGE_LABELS[item.stage]}
        {item.stage === "need_approval" && item.quote !== null && ` · £${item.quote}`}
      </p>
      {latest ? (
        <div className="bg-muted rounded-md p-3 text-[13px]">
          <strong>Latest · {hhmm(latest.date)}</strong> · {latest.route}
          <p tabIndex={0} className="mt-1 max-h-36 overflow-y-auto whitespace-pre-wrap">
            {latest.text}
          </p>
        </div>
      ) : (
        <p className="text-muted-foreground text-xs">No email on this case yet.</p>
      )}
      <Resolve path={path} value={String(id)} label={`Add to #${id}`} />
    </section>
  );
}

function Resolve({ path, value, label, hint }: { path: string; value: string; label: string; hint?: string }) {
  return (
    <ActionForm action={path}>
      <input type="hidden" name="answer" value={value} />
      <div className={hint ? "flex items-center justify-between gap-3 border-t pt-4" : undefined}>
        {hint && <p className="text-muted-foreground text-[13px]">{hint}</p>}
        <Button variant={hint ? "outline" : "default"} className={hint ? undefined : "w-full"}>
          {label}
        </Button>
      </div>
    </ActionForm>
  );
}
