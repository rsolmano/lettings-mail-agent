import { describe, expect, test } from "bun:test";
import { HANDOVER_TOPICS } from "../rules/handover.ts";
import { nextUrgency, URGENCY_DEFINITIONS } from "../rules/urgency.ts";
import { choice, fakeLlm } from "../testing/fake-llm.ts";
import { assess } from "./assess.ts";

const leak = { messageId: "msg_2", caseTitle: null, text: "It's dripping through the bathroom light fitting." };
const nothingForAPerson = choice({ none: 0.95, legal: 0.02, complaint_about_agency: 0.02, payment_dispute: 0.01 });

function answering(urgency: Record<string, number>, forAPerson = nothingForAPerson) {
  return fakeLlm({ decide: () => ({ urgency: choice(urgency), for_a_person: forAPerson }) });
}

describe("assess", () => {
  test("asks the decision model with the rules' own definitions as the criteria", async () => {
    const llm = answering({ emergency: 0.9, urgent: 0.08, routine: 0.02 });
    await assess(llm, leak);

    const [request] = llm.decisions;
    expect(request?.model).toBe("typesafe/jev-1.16");
    expect(request?.state).toEqual({ case: null, email: leak.text });
    expect(request?.questions.urgency?.criteria).toEqual(URGENCY_DEFINITIONS);
    expect(request?.questions.for_a_person?.criteria).toMatchObject(HANDOVER_TOPICS);
  });

  test("takes the likeliest urgency and explains it in words with its confidence and the alternatives", async () => {
    const assessment = await assess(answering({ emergency: 0.05, urgent: 0.8, routine: 0.15 }), leak);
    expect(assessment.urgency).toBe("urgent");
    expect(assessment.why).toBe("Urgent (80%; routine 15%; emergency 5%) · Nothing for a person (95%; legal 2%; complaint about agency 2%; payment dispute 1%)");
  });

  test("leaves out alternatives the model all but ruled out, and names a topic for a person", async () => {
    const forAPerson = choice({ none: 0.2, legal: 0.004, complaint_about_agency: 0, payment_dispute: 0.796 });
    const assessment = await assess(answering({ emergency: 1, urgent: 0, routine: 0 }, forAPerson), leak);
    expect(assessment.why).toBe("Emergency (100%) · For a person: payment dispute (80%; nothing 20%)");
  });

  test("calls it an emergency from a probability of 0.3, because in doubt it errs on the urgent side", async () => {
    const assessment = await assess(answering({ emergency: 0.3, urgent: 0.6, routine: 0.1 }), leak);
    expect(assessment.urgency).toBe("emergency");
  });

  test("hands over a matter for a person, naming the likeliest topic", async () => {
    const forAPerson = choice({ none: 0.2, legal: 0.05, complaint_about_agency: 0.05, payment_dispute: 0.7 });
    const assessment = await assess(answering({ emergency: 0, urgent: 0, routine: 1 }, forAPerson), leak);
    expect(assessment.topic).toEqual({ handOver: true, topic: "payment_dispute" });
  });

  test("hands over when it is not sure enough that nothing is for a person, without naming a topic", async () => {
    const forAPerson = choice({ none: 0.5, legal: 0.2, complaint_about_agency: 0.2, payment_dispute: 0.1 });
    const assessment = await assess(answering({ emergency: 0, urgent: 0, routine: 1 }, forAPerson), leak);
    expect(assessment.topic).toEqual({ handOver: true, topic: null });
  });

  test("leaves the case with the agent when nothing is for a person", async () => {
    const assessment = await assess(answering({ emergency: 0, urgent: 0, routine: 1 }), leak);
    expect(assessment.topic).toEqual({ handOver: false });
  });

  test("counts an option the model left out as 0", async () => {
    const assessment = await assess(answering({ urgent: 0.9, routine: 0.1 }), leak);
    expect(assessment.urgencyProbabilities).toEqual({ emergency: 0, urgent: 0.9, routine: 0.1 });
  });

  test("fails when the decision model gives no probabilities", async () => {
    const llm = fakeLlm({
      decide: () => ({ urgency: { type: "choice", choice: "urgent" }, for_a_person: nothingForAPerson }),
    });
    await expect(assess(llm, leak)).rejects.toThrow("without probabilities");
  });
});

describe("urgency of a case over time", () => {
  test("follows each new assessment up or down", () => {
    expect(nextUrgency("routine", "urgent")).toBe("urgent");
    expect(nextUrgency("urgent", "routine")).toBe("routine");
  });

  test("never leaves an emergency on the agent's say-so; only the operator lowers it", () => {
    expect(nextUrgency("emergency", "routine")).toBe("emergency");
  });
});
