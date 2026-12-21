import { AGENCY_NAME } from "../agency.ts";
import { hhmm } from "../format.ts";
import { POLL_SECONDS } from "../use-cabinet.ts";
import { cn } from "../lib/utils.ts";
import { CountBadge } from "./badges.tsx";

export interface TopBarProps {
  needsYou: number | null;
  serverTime: Date | null;
  estimatedTime?: Date | null;
  reachable: boolean;
  paused?: boolean;
}

export function TopBar({ needsYou, serverTime, estimatedTime, reachable, paused }: TopBarProps) {
  return (
    <header className="sticky top-0 z-20 border-b bg-white/90 backdrop-blur">
      <div className="mx-auto flex h-14 max-w-7xl items-center gap-2 px-4 text-sm sm:gap-6 sm:px-6">
        <a href="/" className="flex items-center gap-2.5 leading-tight font-semibold tracking-tight">
          <span className="bg-primary text-primary-foreground grid size-7 place-items-center rounded-md text-[13px] font-bold">{AGENCY_NAME.charAt(0)}</span>
          <span className="hidden sm:block">
            {AGENCY_NAME}
            <small className="text-muted-foreground block text-xs font-normal">Operator cabinet</small>
          </span>
        </a>
        <nav className="flex gap-1">
          <a href="/" className="bg-muted text-foreground inline-flex items-center gap-2 rounded-md px-3 py-1.5 font-medium">
            Cases
            {needsYou !== null && <CountBadge count={needsYou} hot={needsYou > 0} />}
          </a>
        </nav>
        <div className="flex-1" />
        <LiveStatus estimatedTime={estimatedTime} reachable={reachable} serverTime={serverTime} paused={paused} />
      </div>
    </header>
  );
}

function LiveStatus({ reachable, serverTime, estimatedTime, paused }: Omit<TopBarProps, "needsYou">) {
  return (
    <span className="text-muted-foreground inline-flex items-center gap-2 text-[13px]">
      <span className={cn("size-2 rounded-full", reachable && !paused ? "bg-green-500 ring-3 ring-green-500/20" : "bg-zinc-400 ring-3 ring-zinc-400/20")} />
      <span className="hidden md:inline">{paused ? "Manual refresh" : reachable ? `Live · updates every ${POLL_SECONDS} s` : "Couldn’t reach the cabinet · retrying"} ·</span>
      <span title="The latest time seen in the mail" className="text-right">
        Server time <b className="text-foreground font-semibold tabular-nums">{serverTime ? hhmm(serverTime.toISOString()) : "unknown"}</b>
        {serverTime && estimatedTime && estimatedTime.getTime() - serverTime.getTime() >= 60_000 && (
          <span className="block text-xs text-amber-800">≈ {hhmm(estimatedTime.toISOString())} estimated</span>
        )}
      </span>
    </span>
  );
}
