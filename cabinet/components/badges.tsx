import { CircleAlert, Split, TriangleAlert } from "lucide-react";
import type { Urgency } from "../../agent/rules/vocabulary.ts";
import { capitalised } from "../format.ts";
import { cn } from "../lib/utils.ts";
import { Badge } from "./ui/badge.tsx";
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip.tsx";

const PILL = "rounded-full px-2.5 font-medium";

const URGENCY_STYLES: Record<Urgency, string> = {
  emergency: "border-transparent bg-destructive text-white",
  urgent: "border-amber-200 bg-amber-100 text-amber-800",
  routine: "border-border bg-muted text-zinc-700",
};

export function UrgencyBadge({ urgency, why }: { urgency: Urgency; why: string | null }) {
  const badge = (
    <Badge variant="outline" className={cn(PILL, "relative z-10", URGENCY_STYLES[urgency])}>
      {urgency === "emergency" ? <TriangleAlert /> : <span className="size-1.5 rounded-full bg-current" />}
      {capitalised(urgency)}
    </Badge>
  );
  if (!why) return badge;
  return (
    <Tooltip>
      <TooltipTrigger asChild>{badge}</TooltipTrigger>
      <TooltipContent>{why}</TooltipContent>
    </Tooltip>
  );
}

export function HeldBadge() {
  return (
    <Badge variant="outline" className={cn(PILL, "bg-background")}>
      <Split />
      Held email
    </Badge>
  );
}

export function NewMailBadge({ count }: { count: number }) {
  return <Badge className={cn(PILL, "border-transparent bg-blue-600 text-white")}>{count} new</Badge>;
}

export function UnconfirmedBadge() {
  return (
    <Badge variant="outline" className={cn(PILL, "mt-0.5 border-orange-200 bg-orange-50 text-orange-800")}>
      Unconfirmed address
    </Badge>
  );
}

export function FailedBadge() {
  return (
    <Badge variant="outline" className={cn(PILL, "mt-1 border-red-200 bg-red-50 text-red-700")}>
      <CircleAlert />
      Agent could not move it on
    </Badge>
  );
}

export function CountBadge({ count, hot = false }: { count: number; hot?: boolean }) {
  return (
    <Badge variant="secondary" className={cn("min-w-5.5 rounded-full px-1.5 py-0 tabular-nums", hot ? "bg-destructive text-white" : "bg-black/6 text-foreground")}>
      {count}
    </Badge>
  );
}
