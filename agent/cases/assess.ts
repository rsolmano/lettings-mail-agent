import { type DecisionAnswer, type Llm, LlmError } from "../llm/llm.ts";
import { MODELS } from "../llm/models.ts";
import {
  HANDOVER_TOPICS,
  NO_TOPIC,
  NO_TOPIC_DEFINITION,
  type TopicProbabilities,
  type TopicVerdict,
  topicVerdict,
} from "../rules/handover.ts";
import { URGENCY_DEFINITIONS, type UrgencyProbabilities, urgencyFrom } from "../rules/urgency.ts";
import type { Urgency } from "../rules/vocabulary.ts";

export interface AssessInput {
  messageId: string;
  caseId?: number;
  caseTitle: string | null;
  text: string;
}

export interface Assessment {
  urgency: Urgency;
  urgencyProbabilities: UrgencyProbabilities;
  topic: TopicVerdict;
  topicProbabilities: TopicProbabilities;
  why: string;
}

const TOPIC_CRITERIA = { ...HANDOVER_TOPICS, [NO_TOPIC]: NO_TOPIC_DEFINITION };

export async function assess(llm: Llm, input: AssessInput): Promise<Assessment> {
  const answers = await llm.decide({
    purpose: `assess ${input.messageId}`,
    messageId: input.messageId,
    caseId: input.caseId,
    model: MODELS.assess,
    state: { case: input.caseTitle, email: input.text },
    questions: {
      urgency: {
        type: "choice",
        instructions: "How urgent is the case this email is about, under the lettings agency's rules?",
        criteria: URGENCY_DEFINITIONS,
      },
      for_a_person: {
        type: "choice",
        instructions: "Does this email raise a matter the agency leaves to a member of staff?",
        criteria: TOPIC_CRITERIA,
      },
    },
  });

  const urgencyProbabilities = probabilitiesOf(answers.urgency, Object.keys(URGENCY_DEFINITIONS)) as UrgencyProbabilities;
  const topicProbabilities = probabilitiesOf(answers.for_a_person, Object.keys(TOPIC_CRITERIA)) as TopicProbabilities;
  return {
    urgency: urgencyFrom(urgencyProbabilities),
    urgencyProbabilities,
    topic: topicVerdict(topicProbabilities),
    topicProbabilities,
    why: `urgency ${listed(urgencyProbabilities)}; for a person ${listed(topicProbabilities)}`,
  };
}

function probabilitiesOf(answer: DecisionAnswer | undefined, options: string[]): Record<string, number> {
  const given = answer?.probabilities;
  if (!given) throw new LlmError("decisions: an answer came without probabilities");
  return Object.fromEntries(options.map((option) => [option, given[option] ?? 0]));
}

function listed(probabilities: Record<string, number>): string {
  return Object.entries(probabilities)
    .sort(([, a], [, b]) => b - a)
    .map(([option, probability]) => `${option} ${probability.toFixed(2)}`)
    .join(", ");
}
