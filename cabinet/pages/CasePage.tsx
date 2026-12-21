import { Clock, Hand, House, Mail, UserRound } from "lucide-react";
import type { CaseDetail } from "../../agent/cabinet/routes.ts";
import { FailedBadge, UrgencyBadge } from "../components/badges.tsx";
import { Deadlines } from "../components/Deadlines.tsx";
import { Panel } from "../components/Detail.tsx";
import { Badge } from "../components/ui/badge.tsx";
import { capitalised, duration, hhmm, minutesBetween, plural } from "../format.ts";
import { STAGE_LABELS, waitingForLabel } from "../labels.ts";
import { CaseActions } from "./case/CaseActions.tsx";
import { Timeline } from "./case/Timeline.tsx";

export function CasePage({ view }: { view: CaseDetail }) {
  const { requester, propertyAddress, control, stage } = view;
  return (
    <>
      <title>{`#${view.id} ${view.title}`}</title>
      <div className="flex flex-wrap items-center gap-2">
        <UrgencyBadge urgency={view.urgency} why={view.urgencyWhy} />
        {control !== "agent" && (
          <Badge variant="outline" className="rounded-full bg-white">
            <Hand />
            {control === "taken_over" ? "Taken over by you" : "Handed to you"}
          </Badge>
        )}
        {view.failed && <FailedBadge />}
        <a href="#actions" className="ml-auto underline lg:hidden">
          Actions
        </a>
      </div>
      <h1 className="mt-2 text-2xl font-semibold tracking-tight">
        <span className="text-muted-foreground font-normal">#{view.id}</span> {view.title}
      </h1>
      <div className="text-muted-foreground mt-2 mb-5 flex flex-wrap gap-x-5 gap-y-1 text-[13px]">
        <span>
          <UserRound size={14} className="inline" /> {requester.name} · {requester.role ?? "Unconfirmed address"}
          {requester.name !== requester.email && ` · ${requester.email}`}
        </span>
        {propertyAddress && (
          <span>
            <House size={14} className="inline" /> {propertyAddress}
          </span>
        )}
      </div>
      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_390px]">
        <div className="min-w-0 space-y-5">
          {control !== "agent" && <Stop view={view} />}
          <Panel
            title="What the agent knows"
            extra={
              <span className="text-muted-foreground text-xs">
                {stage === "new" && control !== "agent" ? "Opened" : STAGE_LABELS[stage]} · Waiting for:{" "}
                {waitingForLabel(view.waitingOn, requester.role)}
              </span>
            }
          >
            {view.contextMissing && (
              <p className="text-amber-900">Contacts could not be reached. Landlord, limit and contractor details may be missing.</p>
            )}
            <dl className="divide-y">
              {view.known.map(({ label, value }) => (
                <div key={label} className="grid grid-cols-[30%_1fr] gap-3 py-2 first:pt-0 last:pb-0 sm:grid-cols-[120px_1fr]">
                  <dt className="text-muted-foreground">{label}</dt>
                  <dd className="whitespace-pre-wrap">{value}</dd>
                </div>
              ))}
            </dl>
          </Panel>
          {(stage !== "closed" || view.due.owed.length > 0) && <Deadlines due={view.due} clocks={view} />}
          <Timeline entries={view.timeline} />
        </div>
        <aside id="actions" className="min-w-0 scroll-mt-20 lg:sticky lg:top-20">
          <CaseActions view={view} />
        </aside>
      </div>
    </>
  );
}

function Stop({ view }: { view: CaseDetail }) {
  const taken = view.control === "taken_over";
  const minutes = minutesBetween(view.stoppedAt, view.serverTime);
  const fresh = view.mailSinceStop;
  return (
    <section
      className={`space-y-2 rounded-xl border p-4 ${!taken && view.urgency === "emergency" ? "border-red-200 bg-red-50 text-red-900" : "border-amber-200 bg-amber-50 text-amber-950"}`}
    >
      <h2 className="font-semibold">
        <Hand size={16} className="mr-2 inline" />
        {taken ? "You have taken this case over" : "Why the agent stopped"}
      </h2>
      <p>{taken ? "The agent sends nothing until you return or close the case." : capitalised(view.handoverReason ?? "No reason recorded.")}</p>
      {!taken && view.urgencyWhy && view.urgencyWhy !== view.handoverReason && <p>{view.urgencyWhy}</p>}
      {view.stoppedAt && (
        <p className="text-[13px] tabular-nums">
          <Clock size={14} className="mr-1 inline" /> {taken ? "Taken over at" : "Waiting for you since"} {hhmm(view.stoppedAt)}
          {minutes !== null && <strong> · {duration(minutes)}</strong>}
        </p>
      )}
      {fresh.length > 0 && (
        <a href="#new-mail" className="block text-[13px] underline underline-offset-2">
          <Mail size={14} className="mr-1 inline" /> {plural(fresh.length, "new email")} since ·{" "}
          {fresh.map((letter) => `${hhmm(letter.date)} ${letter.from}`).join(", ")}
        </a>
      )}
    </section>
  );
}
