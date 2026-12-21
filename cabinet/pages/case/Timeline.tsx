import { useState } from "react";
import type { Letter, TimelineEntry } from "../../../agent/cabinet/case-view.ts";
import { AGENCY_NAME } from "../../agency.ts";
import { Panel } from "../../components/Detail.tsx";
import { NewMailBadge } from "../../components/badges.tsx";
import { capitalised, hhmm, plural } from "../../format.ts";
import { cn } from "../../lib/utils.ts";

export function Timeline({ entries }: { entries: TimelineEntry[] }) {
  const [steps, setSteps] = useState(true);
  const newestFirst = [...entries].reverse();
  const mail = newestFirst.filter((entry) => entry.type === "letter");
  const newestNew = mail.find((letter) => letter.arrivedSinceStop);
  const threads = new Set(mail.flatMap((letter) => (letter.thread ? [letter.thread] : [])));
  return (
    <Panel
      title="Mail and steps"
      extra={
        <label className="text-muted-foreground flex cursor-pointer items-center gap-2 text-[13px]">
          <input
            type="checkbox"
            role="switch"
            checked={steps}
            onChange={(e) => setSteps(e.target.checked)}
            className="bg-muted checked:bg-primary h-5 w-9 cursor-pointer appearance-none rounded-full border p-0.5 before:block before:size-3.5 before:rounded-full before:bg-white before:shadow checked:before:translate-x-4"
          />{" "}
          Agent steps
        </label>
      }
    >
      <p className="text-muted-foreground text-xs">
        {plural(mail.length, "email")} · {plural(threads.size, "thread")} · Newest first
      </p>
      <ol className="relative space-y-2 before:absolute before:inset-y-3 before:left-4 before:border-l">
        {newestFirst.map((entry, index) =>
          entry.type === "letter" ? (
            <li key={index} id={newestNew === entry ? "new-mail" : undefined} className="relative scroll-mt-20 py-1">
              <Email letter={entry} />
            </li>
          ) : (
            (steps || entry.important) && (
              <li key={index} className={cn("text-muted-foreground relative flex gap-2 pl-11 text-[13px]", entry.important && "text-amber-900")}>
                <span className="absolute top-1.5 left-3 size-2.5 rounded-full border-2 bg-white" />
                {entry.date && <time className="shrink-0 tabular-nums">{hhmm(entry.date)}</time>}
                <span>{capitalised(entry.text)}</span>
              </li>
            )
          ),
        )}
      </ol>
    </Panel>
  );
}

function Email({ letter }: { letter: Letter }) {
  const inbound = letter.direction === "inbound";
  const sender = inbound ? letter.from : AGENCY_NAME;
  const initials = sender
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0])
    .join("")
    .toUpperCase();
  return (
    <article className="flex items-start gap-3">
      <span
        aria-hidden
        className={cn(
          "grid size-8 shrink-0 place-items-center rounded-full text-xs font-semibold ring-2 ring-white",
          inbound ? "bg-zinc-200" : "bg-primary text-white",
        )}
      >
        {initials}
      </span>
      <div
        className={cn(
          "min-w-0 flex-1 rounded-lg border",
          !inbound && "bg-zinc-50",
          letter.arrivedSinceStop && "border-blue-300 ring-2 ring-blue-100",
          letter.direction === "pending" && "border-amber-300 bg-amber-50",
        )}
      >
        <header className="text-muted-foreground flex flex-wrap items-center gap-x-2 gap-y-1 border-b px-3 py-2 text-xs">
          <strong className="text-foreground text-[13px]">{sender}</strong> → {inbound ? AGENCY_NAME : letter.to}
          {letter.arrivedSinceStop && <NewMailBadge count={1} />}
          <span className="text-foreground rounded-md border bg-white px-1.5 py-0.5">{capitalised(letter.label)}</span>
          <span className="ml-auto tabular-nums">
            {letter.thread && `Thread ${letter.thread} · `}
            {hhmm(letter.date)}
          </span>
        </header>
        <p className="p-3 leading-relaxed whitespace-pre-wrap">{letter.text}</p>
      </div>
    </article>
  );
}
