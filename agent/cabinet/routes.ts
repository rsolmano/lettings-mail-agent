import type { BunRequest } from "bun";
import { eq } from "drizzle-orm";
import type { ContactBook } from "../cases/contacts.ts";
import type { Store } from "../store/db.ts";
import { cases } from "../store/schema.ts";
import { estimatedNow } from "../clock.ts";
import { choicesFor, closeByOperator, recipientsFor, resolveHeld, returnCase, sendAsOperator, takeOver } from "./actions.ts";
import { fromThisSite, withPassword } from "./auth.ts";
import { type CasePageExtras, casePage, heldMailPage } from "./case-page.ts";
import { type CaseContext, caseView, heldMailView } from "./case-view.ts";
import { cabinetPage } from "./page.ts";
import { cabinetView } from "./view.ts";

export interface CabinetDeps {
  store: Store;
  contacts: ContactBook;
  password: string;
  showEstimatedTime?: boolean;
  onDecided?: () => void;
  onQueued?: () => void;
  onResolved?: () => void;
}

export function cabinetRoutes({ store, contacts, password, showEstimatedTime = false, onDecided = () => {}, onQueued = () => {}, onResolved = () => {} }: CabinetDeps) {
  const estimate = () => (showEstimatedTime ? estimatedNow(store, new Date()) : null);
  const showCase = async (id: number, extras: Omit<CasePageExtras, "choices" | "recipients"> = {}, status = 200) => {
    const context = await caseContext(store, contacts, id);
    const view = caseView(store, id, context, estimate());
    if (!view) return notFound();
    return html(casePage(view, { ...extras, choices: choicesFor(store, id, context), recipients: recipientsFor(store, id, context) }), status);
  };
  const people = () => contacts.peopleWithPersonalData().catch(() => null);
  return {
    "/": withPassword(password, () => html(cabinetPage(cabinetView(store, estimate())))),
    "/cases/:id": {
      GET: withPassword(password, (req: BunRequest<"/cases/:id">) => showCase(Number(req.params.id), { notice: noticeIn(req) })),
    },
    "/cases/:id/return": {
      POST: withPassword(password, async (req: BunRequest<"/cases/:id/return">) => {
        if (!fromThisSite(req)) return forbidden();
        const id = Number(req.params.id);
        const form = await req.formData();
        const draft = { action: field(form, "action"), text: field(form, "text") };
        const result = returnCase(store, id, { ...draft, urgency: field(form, "urgency") }, await caseContext(store, contacts, id));
        if ("refused" in result) return showCase(id, { refused: result.refused, draft }, 409);
        onDecided();
        return seeCase(id, result.done);
      }),
    },
    "/cases/:id/take-over": {
      POST: withPassword(password, (req: BunRequest<"/cases/:id/take-over">) => {
        if (!fromThisSite(req)) return forbidden();
        const id = Number(req.params.id);
        const result = takeOver(store, id);
        return "refused" in result ? showCase(id, { refused: result.refused }, 409) : seeCase(id, result.done);
      }),
    },
    "/cases/:id/close": {
      POST: withPassword(password, (req: BunRequest<"/cases/:id/close">) => {
        if (!fromThisSite(req)) return forbidden();
        const id = Number(req.params.id);
        const result = closeByOperator(store, id);
        return "refused" in result ? showCase(id, { refused: result.refused }, 409) : seeCase(id, result.done);
      }),
    },
    "/cases/:id/send": {
      POST: withPassword(password, async (req: BunRequest<"/cases/:id/send">) => {
        if (!fromThisSite(req)) return forbidden();
        const id = Number(req.params.id);
        const form = await req.formData();
        const draft = { to: field(form, "to"), email: field(form, "email") };
        const result = sendAsOperator(store, id, { to: draft.to, text: draft.email }, await caseContext(store, contacts, id), await people());
        if ("refused" in result) return showCase(id, { refused: result.refused, draft }, 409);
        onQueued();
        return seeCase(id, result.done);
      }),
    },
    "/mail/:id": {
      GET: withPassword(password, (req: BunRequest<"/mail/:id">) => {
        const view = heldMailView(store, req.params.id);
        return view ? html(heldMailPage(view, noticeIn(req))) : notFound();
      }),
    },
    "/mail/:id/resolve": {
      POST: withPassword(password, async (req: BunRequest<"/mail/:id/resolve">) => {
        if (!fromThisSite(req)) return forbidden();
        const view = heldMailView(store, req.params.id);
        if (!view) return notFound();
        const answer = field(await req.formData(), "answer");
        const result = resolveHeld(store, view.messageId, answer, view.candidates.map((kase) => kase.id));
        if ("refused" in result) return html(heldMailPage(view, result.refused), 409);
        onResolved();
        return see(`/mail/${encodeURIComponent(view.messageId)}`, result.done);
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
      limit: owner?.property.approval_limit.amount ?? null,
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

function seeCase(id: number, notice: string): Response {
  return see(`/cases/${id}`, notice);
}

function see(path: string, notice: string): Response {
  return new Response(null, { status: 303, headers: { location: `${path}?notice=${encodeURIComponent(notice)}` } });
}

function forbidden(): Response {
  return new Response("Forms are accepted only from the cabinet itself", { status: 403 });
}

function noticeIn(req: Request): string | null {
  return new URL(req.url).searchParams.get("notice");
}

export function html(body: string, status = 200): Response {
  return new Response(body, { status, headers: { "content-type": "text/html; charset=utf-8" } });
}

function notFound(): Response {
  return new Response("Not found", { status: 404 });
}
