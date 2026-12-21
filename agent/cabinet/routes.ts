import type { BunRequest } from "bun";
import { count, eq, ne } from "drizzle-orm";
import type { ContactBook } from "../cases/contacts.ts";
import { approvalLimit } from "../rules/approval.ts";
import { AGENCY_SIGNATURE } from "../rules/templates.ts";
import { estimatedNow } from "../clock.ts";
import type { Store } from "../store/db.ts";
import { cases, messages } from "../store/schema.ts";
import { type ActionResult, choicesFor, closeByOperator, recipientsFor, resolveHeld, returnCase, sendAsOperator, takeOver } from "./actions.ts";
import { fromThisSite, withPassword } from "./auth.ts";
import { type CaseContext, type CaseView, caseView, heldMailView } from "./case-view.ts";
import { ASSETS_PATH, builtCabinet } from "./static.ts";
import { cabinetView } from "./view.ts";

export interface CaseDetail extends CaseView {
  choices: NonNullable<ReturnType<typeof choicesFor>>;
  recipients: ReturnType<typeof recipientsFor>;
  needsYou: number;
}

function needsYou(store: Store) {
  const held = store.db.select({ n: count() }).from(messages).where(eq(messages.status, "awaiting_operator")).get()!;
  const stopped = store.db.select({ n: count() }).from(cases).where(ne(cases.control, "agent")).get()!;
  return held.n + stopped.n;
}

function json(data: unknown, status = 200) {
  return Response.json(data, { status, headers: { "cache-control": "no-store" } });
}

export interface CabinetDeps {
  store: Store;
  contacts: ContactBook;
  password: string;
  dist: string;
  showEstimatedTime?: boolean;
  onDecided?: () => void;
  onQueued?: () => void;
  onResolved?: () => void;
}

export function cabinetRoutes({ store, contacts, password, dist, showEstimatedTime = false, onDecided = () => {}, onQueued = () => {}, onResolved = () => {} }: CabinetDeps) {
  const estimate = () => showEstimatedTime ? estimatedNow(store, new Date()) : null;
  const showCase = async (id: number) => {
    if (!Number.isSafeInteger(id)) return notFound();
    const context = await caseContext(store, contacts, id);
    const view = caseView(store, id, context, estimate());
    if (!view) return notFound();
    return json({
      ...view,
      choices: choicesFor(store, id, context)!,
      recipients: view.control === "taken_over" ? recipientsFor(store, id, context) : [],
      needsYou: needsYou(store),
    } satisfies CaseDetail);
  };
  const people = () => contacts.peopleWithPersonalData().catch(() => null);
  const app = builtCabinet(dist, AGENCY_SIGNATURE);
  return {
    "/": withPassword(password, app.page),
    [`${ASSETS_PATH}:file`]: withPassword(password, app.asset),
    "/api/cabinet": withPassword(password, async () => json(await cabinetView(store, contacts, estimate()))),
    "/api/cases/:id": {
      GET: withPassword(password, (req: BunRequest<"/api/cases/:id">) => showCase(Number(req.params.id))),
    },
    "/cases/:id": {
      GET: withPassword(password, (req: BunRequest<"/cases/:id">) => caseOf(store, Number(req.params.id)) ? app.page() : notFound()),
    },
    "/cases/:id/return": {
      POST: withPassword(password, async (req: BunRequest<"/cases/:id/return">) => {
        if (!fromThisSite(req)) return forbidden();
        const id = Number(req.params.id);
        const form = await req.formData();
        const draft = { action: field(form, "action"), text: field(form, "text") };
        const result = returnCase(store, id, { ...draft, urgency: field(form, "urgency") }, await caseContext(store, contacts, id));
        if ("done" in result) onDecided();
        return actionResponse(req, `/cases/${id}`, result);
      }),
    },
    "/cases/:id/take-over": {
      POST: withPassword(password, (req: BunRequest<"/cases/:id/take-over">) => {
        if (!fromThisSite(req)) return forbidden();
        const id = Number(req.params.id);
        return actionResponse(req, `/cases/${id}`, takeOver(store, id));
      }),
    },
    "/cases/:id/close": {
      POST: withPassword(password, (req: BunRequest<"/cases/:id/close">) => {
        if (!fromThisSite(req)) return forbidden();
        const id = Number(req.params.id);
        return actionResponse(req, `/cases/${id}`, closeByOperator(store, id));
      }),
    },
    "/cases/:id/send": {
      POST: withPassword(password, async (req: BunRequest<"/cases/:id/send">) => {
        if (!fromThisSite(req)) return forbidden();
        const id = Number(req.params.id);
        const form = await req.formData();
        const draft = { to: field(form, "to"), email: field(form, "email") };
        const result = sendAsOperator(store, id, { to: draft.to, text: draft.email }, await caseContext(store, contacts, id), await people());
        if ("done" in result) onQueued();
        return actionResponse(req, `/cases/${id}`, result);
      }),
    },
    "/mail/:id": {
      GET: withPassword(password, (req: BunRequest<"/mail/:id">) => {
        const exists = store.db.select({ id: messages.id }).from(messages).where(eq(messages.id, req.params.id)).get();
        return exists ? app.page() : notFound();
      }),
    },
    "/api/mail/:id": {
      GET: withPassword(password, (req: BunRequest<"/api/mail/:id">) => {
        const view = heldMailView(store, req.params.id);
        return view ? json({ ...view, needsYou: needsYou(store) }) : notFound();
      }),
    },
    "/mail/:id/resolve": {
      POST: withPassword(password, async (req: BunRequest<"/mail/:id/resolve">) => {
        if (!fromThisSite(req)) return forbidden();
        const view = heldMailView(store, req.params.id);
        if (!view) return notFound();
        const answer = field(await req.formData(), "answer");
        const result = resolveHeld(store, view.messageId, answer, view.candidates.map((kase) => kase.id));
        if ("done" in result) onResolved();
        return actionResponse(req, `/mail/${encodeURIComponent(view.messageId)}`, result);
      }),
    },
  };
}

export async function caseContext(store: Store, contacts: ContactBook, id: number): Promise<CaseContext | null> {
  const kase = caseOf(store, id);
  if (!kase) return null;
  try {
    const owner = await contacts.landlordOf(kase.propertyId);
    const contractors = await contacts.contractorsFor(kase.trade);
    return {
      landlord: owner ? { email: owner.landlord.email, name: owner.landlord.name } : null,
      limit: approvalLimit(owner?.property),
      contractors: contractors.map((contractor) => ({ email: contractor.email, name: contractor.name })),
    };
  } catch {
    return null;
  }
}

function caseOf(store: Store, id: number) {
  return Number.isInteger(id) ? store.db.select().from(cases).where(eq(cases.id, id)).get() : undefined;
}

function field(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === "string" ? value : "";
}

function actionResponse(req: Request, path: string, result: ActionResult): Response {
  if ("refused" in result) return json(result, 409);
  return req.headers.get("accept") === "application/json" ? json(result) : see(path, result.done);
}

function see(path: string, notice: string): Response {
  return new Response(null, { status: 303, headers: { location: `${path}?notice=${encodeURIComponent(notice)}` } });
}

function forbidden(): Response {
  return new Response("Forms are accepted only from the cabinet itself", { status: 403 });
}

function notFound(): Response {
  return new Response("Not found", { status: 404 });
}
