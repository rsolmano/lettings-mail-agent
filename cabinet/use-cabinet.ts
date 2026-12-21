import { useEffect, useState } from "react";
import type { CabinetView } from "../agent/cabinet/view.ts";

export const POLL_SECONDS = 5;

export type CabinetJson = Omit<CabinetView, "serverTime" | "estimatedTime"> & { serverTime: string | null; estimatedTime: string | null };

export interface CabinetState {
  view: CabinetView | null;
  reachable: boolean;
}

export function fromJson(json: CabinetJson): CabinetView {
  return { ...json, serverTime: json.serverTime ? new Date(json.serverTime) : null, estimatedTime: json.estimatedTime ? new Date(json.estimatedTime) : null };
}

async function fetchCabinet(): Promise<CabinetView> {
  const response = await fetch(new URL("/api/cabinet", window.location.origin), { cache: "no-store" });
  if (!response.ok) throw new Error(`cabinet answered ${response.status}`);
  return fromJson(await response.json());
}

export function useCabinet(): CabinetState {
  const [state, setState] = useState<CabinetState>({ view: null, reachable: true });
  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      try {
        const view = await fetchCabinet();
        if (active) setState({ view, reachable: true });
      } catch {
        if (active) setState((previous) => ({ ...previous, reachable: false }));
      }
      if (active) timer = setTimeout(load, POLL_SECONDS * 1000);
    }
    void load();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, []);
  return state;
}
