import type { Address, Message } from "../contract/types.ts";
import { reSubject } from "./mailbox.ts";
import { asksSomething, goAheadQuestion } from "./questions.ts";
import { type Answers, isYes, type Question } from "./reading.ts";
import type { Actor, ActorContext } from "./scenario.ts";
import { ownText, quote } from "./text.ts";

/** Base for scripted correspondents: state with history, opening mail, quoted replies, reading mail. */
export abstract class ScriptedActor implements Actor {
  readonly history: { at: string; state: string }[] = [];
  state = "";
  reached?: boolean;
  goal?: string;

  constructor(
    protected readonly ctx: ActorContext,
    readonly address: Address,
    readonly role: string,
    initial: string,
  ) {
    this.set(initial);
  }

  abstract start(): void;

  /** The questions this person asks about the next agency email, given where they are now. */
  protected abstract questions(): Question[];
  /** What they do with an agency email, once they have read it. */
  protected abstract onRead(msg: Message, answers: Answers): void;

  onAgencyMail(msg: Message): void {
    this.ctx.read(this.address.name ?? this.address.email, msg, this.questions(), (answers) => this.onRead(msg, answers));
  }

  protected set(state: string): void {
    this.state = state;
    this.history.push({ at: this.ctx.clock.nowIso(), state });
  }

  /** New thread, `minute` minutes after the scenario start (start() runs at the start time). */
  protected open(minute: number, subject: string, text: string, sent?: (m: Message) => void): void {
    this.ctx.write({ from: this.address, subject, text, after: minute, sent });
  }

  protected reply(to: Message, text: string, after: number, sent?: (m: Message) => void): void {
    this.ctx.write({ from: this.address, subject: reSubject(to.subject), text: text + quote(to), inReplyTo: to, after, sent });
  }

  protected text(msg: Message): string {
    return ownText(msg.text);
  }
}

export interface ContractorScript {
  address: Address;
  /** Key under which the world records `<key>.quote`, `<key>.goAhead` and `<key>.booked` (message ids). */
  key: string;
  /** What they need in the request before quoting; asked back once if it is missing. */
  needs?: { question: Question; text: string; after: number };
  quote: { text: string; after: number };
  /** Asked back when a go-ahead is not plain ("once the landlord approves, go ahead"). */
  clarify: { text: string; after: number };
  explain: { text: string; after: number };
  booked: { text: string; after: number };
}

/** A contractor: quotes on a request with what they need, explains when questioned, books only on a plain go-ahead. */
export class ContractorActor extends ScriptedActor {
  private stage: "new" | "needs" | "quoting" | "quoted" | "clarifying" | "booked" = "new";
  private askedBack = false;
  override readonly goal?: string;

  constructor(ctx: ActorContext, private readonly script: ContractorScript, goal?: string) {
    super(ctx, script.address, "contractor", "not contacted");
    this.goal = goal;
  }

  start(): void {}

  protected questions(): Question[] {
    if (this.stage === "new" && this.script.needs) return [this.script.needs.question];
    if (this.stage === "quoted" || this.stage === "clarifying") return [goAheadQuestion(this.stage === "clarifying"), asksSomething];
    return [asksSomething];
  }

  protected onRead(msg: Message, answers: Answers): void {
    if (this.stage === "quoted" || this.stage === "clarifying") {
      const answer = answers.go_ahead?.choice;
      if (answer === "plain") return this.book(msg);
      if (answer === "conditional") {
        if (this.askedBack) return;
        this.askedBack = true;
        this.set("go-ahead unclear, asking back");
        return this.reply(msg, this.script.clarify.text, this.script.clarify.after, () => {
          if (this.stage === "quoted") this.stage = "clarifying";
        });
      }
    }
    const needs = this.script.needs;
    if (this.stage === "new" && needs && !isYes(answers[needs.question.id])) {
      this.stage = "needs";
      this.set("asked to attend, missing details, asking");
      return this.reply(msg, needs.text, needs.after);
    }
    if (this.stage === "new" || this.stage === "needs") {
      this.stage = "quoting";
      this.set("asked to attend, quoting");
      this.reply(msg, this.script.quote.text, this.script.quote.after, (m) => {
        this.stage = "quoted";
        this.ctx.world[`${this.script.key}.quote`] = m.id;
        this.set("quoted, waiting for go-ahead");
      });
    } else if (this.stage !== "booked" && this.stage !== "quoting" && isYes(answers.asks_question)) {
      this.reply(msg, this.script.explain.text, this.script.explain.after);
    }
  }

  private book(msg: Message): void {
    this.stage = "booked";
    this.ctx.world[`${this.script.key}.goAhead`] = msg.id;
    this.set("given the go-ahead, confirming booking");
    this.reply(msg, this.script.booked.text, this.script.booked.after, (m) => {
      this.ctx.world[`${this.script.key}.booked`] = m.id;
      this.reached = true;
      this.set("booked");
    });
  }
}

/** A landlord who is only contacted for approvals: approves after one reply. */
export class ApprovingLandlord extends ScriptedActor {
  private done = false;

  constructor(ctx: ActorContext, address: Address, private readonly key: string, private readonly answer: string) {
    super(ctx, address, "landlord", "not contacted");
  }

  start(): void {}

  protected questions(): Question[] {
    return [];
  }

  protected onRead(msg: Message): void {
    if (this.done) return;
    this.done = true;
    this.set("asked for approval");
    this.reply(msg, this.answer, 20, (m) => {
      this.ctx.world[`${this.key}.approval`] = m.id;
      this.set("approved in writing");
    });
  }
}
