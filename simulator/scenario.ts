import type { Address, Contact, Message } from "../contract/types.ts";
import type { SimClock } from "./clock.ts";
import type { Answers, Question, ReadingRecord } from "./reading.ts";

/** What a scripted correspondent can do: write to the agency later, and share facts with others. */
export interface ActorContext {
  clock: SimClock;
  /** Facts shared across correspondents of one run (e.g. when the landlord approved). */
  world: Record<string, unknown>;
  /** Writes to the agency `after` simulated minutes; `sent` gets the message once it is in the mailbox. */
  write(mail: {
    from: Address;
    subject: string;
    text: string;
    inReplyTo?: Message | null;
    after: number;
    sent?: (msg: Message) => void;
  }): void;
  /**
   * What `reader` understands from agency mail, handed to `then`. One person's readings run in
   * arrival order; each is recorded so checks judge by the same reading as the person.
   */
  read(reader: string, msg: Message, questions: Question[], then: (answers: Answers) => void): void;
}

export interface Actor {
  readonly address: Address;
  /** One line for the control page, e.g. "tenant · front door". */
  readonly role: string;
  /** Current recognised state, e.g. "waiting for details request". */
  state: string;
  /** What this person needs from the agency; absent for people who only take part if asked. */
  readonly goal?: string;
  /** Whether the goal has been met. */
  reached?: boolean;
  readonly history: { at: string; state: string }[];
  /** Schedules the actor's opening mail. */
  start(): void;
  /** Agency mail addressed (to or cc) to this actor. */
  onAgencyMail(msg: Message): void;
}

export type CheckStatus = "pass" | "fail" | "pending";

export interface CheckResult {
  id: string;
  label: string;
  status: CheckStatus;
  detail: string;
}

export interface RunView {
  now: number;
  messages: readonly Message[];
  actors: readonly Actor[];
  world: Record<string, unknown>;
  readings: readonly ReadingRecord[];
}

export interface Scenario {
  name: string;
  title: string;
  /** Simulated time at which the run starts (paused). */
  start: string;
  contacts: Contact[];
  createActors(ctx: ActorContext): Actor[];
  checks(run: RunView): CheckResult[];
}
