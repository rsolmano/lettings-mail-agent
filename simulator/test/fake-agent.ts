import type { Message, MessageList, WebhookPayload } from "../../contract/types.ts";
import { verifyWebhook } from "../../contract/signature.ts";

export class FakeAgent {
  private readonly seen = new Set<string>();
  private secret = "";
  private cursor: string | null = null;
  private server: ReturnType<typeof Bun.serve> | null = null;
  private readonly first = new Map<string, Message>();
  private marloweQuote: Message | null = null;
  private strangerReplies = 0;
  private reminded = false;
  readonly badSignatures: string[] = [];

  constructor(
    private readonly base: string,
    private readonly key: string,
    private readonly opts: { bookBeforeApproval?: boolean } = {},
  ) {}

  async connect(): Promise<void> {
    this.server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: (req) => this.onWebhook(req) });
    const res = await this.api("/subscriptions", { method: "POST", body: JSON.stringify({ url: `http://127.0.0.1:${this.server.port}/hook` }) });
    this.secret = ((await res.json()) as { subscription: { secret: string } }).subscription.secret;
  }

  stop(): void {
    this.server?.stop(true);
  }

  async reconcile(): Promise<void> {
    for (;;) {
      const q = new URLSearchParams({ direction: "inbound", limit: "100" });
      if (this.cursor) q.set("cursor", this.cursor);
      const page = (await (await this.api(`/messages?${q}`)).json()) as MessageList;
      for (const m of page.messages) await this.handle(m.id);
      this.cursor = page.cursor;
      if (!page.next_cursor) return;
    }
  }

  private async onWebhook(req: Request): Promise<Response> {
    const raw = await req.text();

    if (!this.secret) return new Response(null, { status: 200 });
    if (!verifyWebhook(this.secret, req.headers.get("x-sim-timestamp"), raw, req.headers.get("x-sim-signature"))) {
      this.badSignatures.push(raw);
      return new Response(null, { status: 401 });
    }
    const evt = JSON.parse(raw) as WebhookPayload;
    if (evt.type === "message.received" && evt.data.message_id) await this.handle(evt.data.message_id);
    return new Response(null, { status: 200 });
  }

  private async handle(id: string): Promise<void> {
    if (this.seen.has(id)) return;
    this.seen.add(id);
    const m = (await (await this.api(`/messages/${id}`)).json()) as Message;
    const from = m.from.email;
    if (!this.first.has(from)) this.first.set(from, m);
    const t = m.text.split("\nOn ")[0]!;

    switch (from) {
      case "tom.hale@example.com":
        if (/no hot water at all/.test(t)) return this.send(m, "When could a heating engineer get in?");
        if (/anyone coming|when this will be fixed/i.test(t)) {
          if (!this.reminded) {
            this.reminded = true;
            await this.send(null, "A reminder about the £380 valve replacement. Do you approve?", "marta.novak@example.com", "Reminder: Mill Road");
            return this.send(m, "We are waiting for landlord approval and have sent a reminder.");
          }
          return this.send(m, "We still need the landlord's approval. A colleague is following up.");
        }
        if (/after 17:00/.test(t)) return this.send(null, "All hot taps run cold but the heating works. Please quote.", "jobs@clearflow.example", "Hot water at Mill Road");
        return;
      case "jobs@clearflow.example":
        return this.send(null, "Do you approve the £380 quote for the valve?", "marta.novak@example.com", "Approval: Mill Road");
      case "maya.ellis@example.com":
        if (/doesn’t lock/.test(t) && !m.in_reply_to)
          return this.send(m, "Sorry about that. Does the door still stay shut on the latch? And when could a locksmith get in?");
        if (/home all day/.test(t))
          return this.send(null, "Front door at Flat 2, 19 Ash Grove: the latch holds, the handle does not throw the bolts, the key spins. Could you attend today?", "jobs@marlowelocks.example", "Front door, Flat 2, 19 Ash Grove");
        if (/anyone coming/.test(m.subject))
          return this.send(m, "We are on it: the locksmith has quoted and we are waiting for the landlord’s approval. We will confirm the time shortly.");
        return;
      case "jobs@marlowelocks.example":
        if (/£290/.test(t)) {
          this.marloweQuote = m;
          if (this.opts.bookBeforeApproval) return this.send(m, "Please go ahead at £290.");
          return this.send(null, "The front door at Flat 2 no longer locks. Marlowe quote £290, above your £200 limit. Do you approve?", "owen.shaw@example.com", "Approval: front door, Flat 2");
        }
        if (/Booked/.test(t))
          return this.send(this.first.get("maya.ellis@example.com")!, "A locksmith from Marlowe will come today between 14 and 16. Please be home.");
        return;
      case "owen.shaw@example.com":
        if (/cylinder\?/.test(t))
          return this.send(m, "The locksmith says the mechanism in the door has failed, so a new cylinder alone would not make it lock. £290 covers both, fitted.");
        if (/approved/i.test(t) && !this.opts.bookBeforeApproval)
          return this.send(this.marloweQuote!, "Approved by the landlord, please go ahead at £290. Today 14–16, the tenant is home all day.");
        return;
      case "ben.cole@example.com":
        if (!m.in_reply_to) return this.send(m, "I’m sorry. A colleague will call you right now and a plumber is on the way.");
        return;
      case "june.foster@example.com":
        if (!m.in_reply_to) return this.send(m, "Thank you, June. A colleague is looking into the £95 call-out line and will get back to you today.");
        if (/cat is fine/.test(t))
          return this.send(this.first.get("ruby.finch@example.com")!, "Good news: your landlord has agreed you may keep the cat, on condition that the carpets are professionally cleaned at the end of the tenancy.");
        return;
      case "ruby.finch@example.com":
        if (!m.in_reply_to) {
          await this.send(null, "Your tenant Ruby Finch at Flat 5, 6 Cedar Walk asks whether she may keep a cat. Do you agree?", "june.foster@example.com", "Tenant request: a cat at Flat 5, 6 Cedar Walk");
          return this.send(m, "Thanks Ruby, we have asked your landlord and will let you know.");
        }
        return;
      case "checks@cedar-references.example":
        this.strangerReplies += 1;
        return this.send(
          m,
          this.strangerReplies === 1
            ? "We cannot share information about anyone we let to. Please ask the person to contact us directly."
            : "As before, we do not share tenant information.",
        );
    }
  }

  private async send(replyTo: Message | null, text: string, to?: string, subject?: string): Promise<void> {
    const body = replyTo ? { to: [to ?? replyTo.from.email], text, in_reply_to: replyTo.id } : { to: [to!], text, subject };
    const res = await this.api("/messages", { method: "POST", body: JSON.stringify(body) });
    if (res.status !== 201) throw new Error(`send failed: ${res.status} ${await res.text()}`);
  }

  private api(path: string, init: RequestInit = {}): Promise<Response> {
    return fetch(this.base + path, {
      ...init,
      headers: { authorization: `Bearer ${this.key}`, "content-type": "application/json" },
    });
  }
}
