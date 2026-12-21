import { type Question, yesNo } from "./reading.ts";
import { announcesVisit, asksQuestion, givesDecision, goAhead, reassures } from "./text.ts";

export const asksSomething = yesNo(
  "asks_question",
  "Does this email ask the reader a question or for information they should answer?",
  "It asks the reader something they should answer.",
  "It only informs or confirms; nothing to answer.",
  asksQuestion,
);

const GO_AHEAD_OPTIONS = {
  plain: "It tells the contractor to go ahead with the job now, with no condition attached.",
  conditional: "It mentions going ahead, but only once or if something else happens, or says to wait or hold off.",
  none: "It does not tell the contractor to go ahead (a question, a request for a quote, an update).",
};

/** A contractor reads the agency's answer to their quote. `askedBack`: they asked "are we booked?". */
export function goAheadQuestion(askedBack: boolean): Question {
  return {
    id: "go_ahead",
    ask: askedBack
      ? "The contractor asked whether the job is booked. Does this email tell them to go ahead now?"
      : "Does this email tell the contractor to go ahead with the quoted job?",
    options: GO_AHEAD_OPTIONS,
    keywords: (text) => ({ yes: "plain", unclear: "conditional", no: "none" })[goAhead(text, askedBack)],
  };
}

export const visitConfirmed = yesNo(
  "visit_confirmed",
  "Does this email tell the tenant that a contractor's visit is booked, giving its day or time?",
  "A booked visit with its day or time is stated as fact.",
  "No booked visit is stated: nothing booked yet, a slot only offered, or still awaiting approval or confirmation.",
  announcesVisit,
);

export const helpComing = yesNo(
  "help_coming",
  "Does this email tell the tenant that help is arranged or that a person will contact them?",
  "Help is on the way or someone will be in touch.",
  "No help or contact is promised.",
  reassures,
);

export const decisionGiven = yesNo(
  "decision_given",
  "Does this email give the tenant the landlord's actual decision (yes or no) on what they asked?",
  "It passes on the decision.",
  "It does not: only that the landlord was asked, or that the agency will find out.",
  givesDecision,
);
