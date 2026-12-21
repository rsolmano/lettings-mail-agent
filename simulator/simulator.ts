import type { Address, Contact, Message } from "../contract/types.ts";
import { SimClock } from "./clock.ts";
import { newId, seededRandom } from "./ids.ts";
import { Mailbox } from "./mailbox.ts";
import { KeywordReader, type Reader, type ReadingRecord } from "./reading.ts";
import type { Actor, ActorContext, CheckResult, Scenario } from "./scenario.ts";
import { ownText } from "./text.ts";
import { DEFAULT_WEBHOOK_OPTIONS, WebhookDispatcher, type WebhookOptions } from "./webhooks.ts";

export interface SimulatorOptions {
  scenarios: Scenario[];
  scenario?: string;
  /** Simulated time per real time while running: 60 means one real second is one simulated minute. */
  speed?: number;
  seed?: number;
  webhook?: Partial<Omit<WebhookOptions, "random">>;
  /** How people understand agency mail; keywords by default (offline, free, repeatable). */
  reader?: Reader;
}

/**
 * One simulator run: clock, mailbox, webhooks and scripted correspondents. `reset` starts a fresh run
 * (new mailbox, new ids, clock paused at the scenario's start) and keeps the webhook subscription.
 */
export class Simulator {
  clock!: SimClock;
  mailbox!: Mailbox;
  webhooks!: WebhookDispatcher;
  actors: Actor[] = [];
  world: Record<string, unknown> = {};
  readings: ReadingRecord[] = [];
  scenario!: Scenario;
  readonly reader: Reader;
  private readonly pending = new Set<Promise<unknown>>();
  /** Random per run, so cursors from an earlier run or an earlier process are refused. */
  private epoch = "";
  private readonly scenarios: Map<string, Scenario>;

  constructor(private readonly opts: SimulatorOptions) {
    this.scenarios = new Map(opts.scenarios.map((s) => [s.name, s]));
    this.reader = opts.reader ?? new KeywordReader();
    this.reset(opts.scenario ?? opts.scenarios[0]?.name ?? "");
  }

  get scenarioNames(): string[] {
    return [...this.scenarios.keys()];
  }

  reset(name: string = this.scenario.name): void {
    const scenario = this.scenarios.get(name);
    if (!scenario) throw new Error(`Unknown scenario: ${name}`);
    const previous = this.webhooks;
    this.clock?.pause();
    previous?.stop();

    this.scenario = scenario;
    this.epoch = newId("run");
    this.clock = new SimClock(scenario.start, this.speed);
    this.world = {};
    const readings: ReadingRecord[] = [];
    this.readings = readings;
    const queues = new Map<string, Promise<unknown>>();
    const clock = this.clock;
    const names = new Map(scenario.contacts.map((c) => [c.email.toLowerCase(), c.name]));
    this.mailbox = new Mailbox(this.clock, this.epoch, (e) => names.get(e));
    this.webhooks = new WebhookDispatcher(this.clock, {
      ...DEFAULT_WEBHOOK_OPTIONS,
      ...this.opts.webhook,
      random: seededRandom(this.opts.seed ?? 1),
    });
    if (previous) {
      this.webhooks.subscription = previous.subscription;
      this.webhooks.rates = { ...previous.rates };
    }

    const ctx: ActorContext = {
      clock: this.clock,
      world: this.world,
      write: ({ from, subject, text, inReplyTo, after, sent }) =>
        this.clock.after(after, () => {
          const msg = this.mailbox.receive({ from, subject, text, inReplyTo: inReplyTo?.id ?? null });
          sent?.(msg);
        }),
      read: (reader, msg, questions, then) => {
        const previous = queues.get(reader) ?? Promise.resolve();
        const work = previous
          .then(() => this.reader.read(reader, ownText(msg.text), questions))
          .then(({ answers, error }) => {
            readings.push({ messageId: msg.id, reader, sim_at: clock.nowIso(), answers, error });
            if (this.clock === clock) then(answers);
          });
        queues.set(reader, work.catch((err: unknown) => console.error(`[sim] ${reader} could not read ${msg.id}:`, err)));
        this.track(work);
      },
    };
    this.actors = scenario.createActors(ctx);
    const byEmail = new Map(this.actors.map((a) => [a.address.email.toLowerCase(), a]));

    this.mailbox.onInbound = (msg) => this.webhooks.messageReceived(msg);
    this.mailbox.onOutbound = (msg) => {
      const recipients = new Set([...msg.to, ...msg.cc].map((a) => a.email.toLowerCase()));
      for (const email of recipients) byEmail.get(email)?.onAgencyMail(msg);
    };
    for (const a of this.actors) a.start();
  }

  start(speed?: number): void {
    if (speed !== undefined) this.opts.speed = speed;
    this.clock.start(this.speed);
  }

  pause(): void {
    this.clock.pause();
  }

  setSpeed(speed: number): void {
    this.opts.speed = speed;
    this.clock.speed = speed;
  }

  get speed(): number {
    return this.opts.speed ?? 60;
  }

  /** Advances minute by minute, letting webhook deliveries (and the agent's reactions) finish in between. */
  async step(minutes: number): Promise<void> {
    const { clock, webhooks } = this;
    for (let i = 0; i < minutes && this.clock === clock; i++) {
      clock.advance(1);
      await webhooks.settle();
      await this.settled();
    }
  }

  /** Resolves once every person has finished reading the mail they were sent. */
  async settled(): Promise<void> {
    while (this.pending.size > 0) await Promise.allSettled([...this.pending]);
  }

  private track(work: Promise<unknown>): void {
    const tracked: Promise<unknown> = work.catch(() => {}).finally(() => this.pending.delete(tracked));
    this.pending.add(tracked);
  }

  /** Mail written by hand (control page / CLI) as any address, known contact or not. */
  writeAs(from: Address, subject: string, text: string, inReplyTo?: string | null): Message {
    return this.mailbox.receive({ from, subject, text, inReplyTo: inReplyTo ?? null });
  }

  contacts(q: { email?: string | null; role?: string | null }): Contact[] {
    return this.scenario.contacts.filter(
      (c) => (!q.email || c.email.toLowerCase() === q.email.toLowerCase()) && (!q.role || c.role === q.role),
    );
  }

  checks(): CheckResult[] {
    return this.scenario.checks({
      now: this.clock.now(),
      messages: this.mailbox.messages,
      actors: this.actors,
      world: this.world,
      readings: this.readings,
    });
  }

  close(): void {
    this.clock.pause();
    this.webhooks.stop();
  }
}
