import type { ContactList, CurrentSubscription } from "../contract/types.ts";
import { ApiFailure, errorResponse } from "./errors.ts";
import type { LlmRouter } from "./llm.ts";
import type { Simulator } from "./simulator.ts";
import { FAULTS, type Fault } from "./webhooks.ts";

export interface ServerOptions {
  apiKey: string;
  /** Serves `/v1/*`; without it those routes answer 404. */
  llm?: LlmRouter;
  /** HTML of the control page served at `/_sim/`. */
  page?: () => string | Promise<string>;
}

/** HTTP surface: the public contract (bearer key) plus `/_sim/*` control routes (local, no key). */
export function createHandler(sim: Simulator, opts: ServerOptions): (req: Request) => Promise<Response> {
  return async (req) => {
    const url = new URL(req.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";
    try {
      if (path === "/_sim" || path.startsWith("/_sim/")) return await control(sim, req, path, opts);
      if (path === "/" && req.method === "GET") return Response.redirect(new URL("/_sim/", url), 302);
      if (req.headers.get("authorization") !== `Bearer ${opts.apiKey}`) {
        return errorResponse(401, "unauthorized", "Missing or invalid API key.", "authentication_error");
      }
      if (path.startsWith("/v1/")) {
        if (!opts.llm) return errorResponse(404, "not_found", "No such route.");
        return await opts.llm.handle(req, path);
      }
      return await contract(sim, req, url, path);
    } catch (err) {
      if (err instanceof ApiFailure) return Response.json(err.body(), { status: err.status });
      console.error("[sim] request failed:", err);
      return errorResponse(500, "internal_error", err instanceof Error ? err.message : String(err));
    }
  };
}

async function contract(sim: Simulator, req: Request, url: URL, path: string): Promise<Response> {
  const m = req.method;
  if (path === "/messages" && m === "GET") return Response.json(sim.mailbox.list(url.searchParams));
  if (path === "/messages" && m === "POST") return Response.json(sim.mailbox.send(await json(req)), { status: 201 });
  const one = path.match(/^\/messages\/([^/]+)$/);
  if (one && m === "GET") {
    const msg = sim.mailbox.get(decodeURIComponent(one[1]!));
    return msg ? Response.json(msg) : errorResponse(404, "not_found", "No message with this id.");
  }
  if (path === "/subscriptions" && m === "POST") {
    const body = (await json(req)) as { url?: unknown } | null;
    return Response.json(await sim.webhooks.subscribe(body?.url), { status: 201 });
  }
  if (path === "/subscriptions" && m === "GET") {
    return Response.json({ subscription: sim.webhooks.subscription } satisfies CurrentSubscription);
  }
  if (path === "/contacts" && m === "GET") {
    const email = url.searchParams.get("email");
    const role = url.searchParams.get("role");
    if (!email && !role) return errorResponse(400, "missing_filter", "Give at least one filter: email or role.");
    if (role && !["tenant", "landlord", "contractor"].includes(role)) {
      return errorResponse(400, "invalid_role", "role must be tenant, landlord or contractor.");
    }
    return Response.json({ contacts: sim.contacts({ email, role }) } satisfies ContactList);
  }
  return errorResponse(404, "not_found", "No such route.");
}

async function control(sim: Simulator, req: Request, path: string, opts: ServerOptions): Promise<Response> {
  const m = req.method;
  const route = path.slice("/_sim".length) || "/";
  if (route === "/" && m === "GET") {
    const html = opts.page ? await opts.page() : "<p>No control page configured.</p>";
    return new Response(html, { headers: { "content-type": "text/html; charset=utf-8" } });
  }
  if (route === "/state" && m === "GET") return Response.json(state(sim, opts.llm));
  if (route === "/llm-calls" && m === "GET") {
    return Response.json({ calls: opts.llm?.calls ?? [], totals: opts.llm?.totals() ?? null, simulator: opts.llm?.totals("simulator") ?? null });
  }
  if (route === "/readings" && m === "GET") return Response.json({ reader: sim.reader.kind, readings: sim.readings });
  if (route === "/messages" && m === "GET") return Response.json({ messages: sim.mailbox.messages });
  if (route === "/deliveries" && m === "GET") return Response.json({ deliveries: sim.webhooks.log });
  if (route === "/checks" && m === "GET") return Response.json({ checks: sim.checks() });

  const body = m === "POST" ? (((await json(req, true)) ?? {}) as Record<string, unknown>) : {};
  if (route === "/clock" && m === "POST") {
    const action = body.action;
    const speed = typeof body.speed === "number" && body.speed > 0 ? body.speed : undefined;
    if (action === "start") sim.start(speed);
    else if (action === "pause") sim.pause();
    else if (action === "speed" && speed) sim.setSpeed(speed);
    else return errorResponse(422, "validation_error", "action must be start, pause or speed.");
    return Response.json(state(sim).clock);
  }
  if (route === "/advance" && m === "POST") {
    const minutes = Number(body.minutes);
    if (!Number.isFinite(minutes) || minutes <= 0) return errorResponse(422, "validation_error", "minutes must be > 0.");
    await sim.step(Math.ceil(minutes));
    return Response.json(state(sim).clock);
  }
  if (route === "/reset" && m === "POST") {
    const name = typeof body.scenario === "string" ? body.scenario : undefined;
    if (name && !sim.scenarioNames.includes(name)) return errorResponse(404, "not_found", `Unknown scenario ${name}.`);
    sim.reset(name);
    opts.llm?.clear();
    return Response.json(state(sim, opts.llm));
  }
  if (route === "/faults" && m === "POST") {
    if (body.next !== undefined) {
      if (!FAULTS.includes(body.next as Fault)) return errorResponse(422, "validation_error", "next must be drop, duplicate or reorder.");
      sim.webhooks.queued.push(body.next as Fault);
    }
    if (body.rates && typeof body.rates === "object") {
      for (const f of FAULTS) {
        const r = (body.rates as Record<string, unknown>)[f];
        if (typeof r === "number" && r >= 0 && r <= 1) sim.webhooks.rates[f] = r;
      }
    }
    if (body.clear === true) {
      sim.webhooks.queued.length = 0;
      sim.webhooks.rates = { drop: 0, duplicate: 0, reorder: 0 };
    }
    if (body.flush === true) sim.webhooks.flushHeld();
    return Response.json({ queued: sim.webhooks.queued, rates: sim.webhooks.rates });
  }
  if (route === "/redeliver" && m === "POST") {
    const ok = typeof body.message_id === "string" && sim.webhooks.redeliver(body.message_id);
    return ok ? Response.json({ ok }) : errorResponse(404, "not_found", "No event for this message id.");
  }
  if (route === "/send" && m === "POST") {
    const from = typeof body.from === "string" ? body.from.trim() : "";
    const text = typeof body.text === "string" ? body.text : "";
    if (!from.includes("@") || !text) return errorResponse(422, "validation_error", "from and text are required.");
    const name = typeof body.name === "string" && body.name ? body.name : sim.contacts({ email: from })[0]?.name;
    const subject = typeof body.subject === "string" && body.subject ? body.subject : "(no subject)";
    const inReplyTo = typeof body.in_reply_to === "string" && body.in_reply_to ? body.in_reply_to : null;
    const msg = sim.writeAs(name ? { email: from, name } : { email: from }, subject, text, inReplyTo);
    return Response.json(msg, { status: 201 });
  }
  return errorResponse(404, "not_found", "No such control route.");
}

export function state(sim: Simulator, llm?: LlmRouter) {
  return {
    scenario: { name: sim.scenario.name, title: sim.scenario.title, available: sim.scenarioNames },
    clock: { now: sim.clock.nowIso(), running: sim.clock.running, speed: sim.speed },
    subscription: sim.webhooks.subscription && {
      url: sim.webhooks.subscription.url,
      created_at: sim.webhooks.subscription.created_at,
    },
    faults: { queued: sim.webhooks.queued, rates: sim.webhooks.rates },
    actors: sim.actors.map((a) => ({ ...a.address, role: a.role, state: a.state, history: a.history })),
    counts: {
      messages: sim.mailbox.messages.length,
      inbound: sim.mailbox.messages.filter((x) => x.direction === "inbound").length,
      outbound: sim.mailbox.messages.filter((x) => x.direction === "outbound").length,
      deliveries: sim.webhooks.log.length,
    },
    llm: llm ? { configured: llm.configured, ...llm.totals(), simulator: llm.totals("simulator") } : null,
    reader: sim.reader.kind,
  };
}

async function json(req: Request, lenient = false): Promise<unknown> {
  const text = await req.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    if (lenient) return null;
    throw new ApiFailure(422, "validation_error", "Body must be valid JSON.");
  }
}
