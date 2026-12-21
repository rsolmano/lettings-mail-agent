import { POLICY } from "./policy.ts";

export const HANDOVER_TOPICS = {
  legal:
    "A legal question about rights and obligations under the tenancy or the law: notices, eviction, ending a tenancy, deposits in dispute, rent withheld, court. Not a tenant asking for the landlord's permission (a pet, decorating, a lodger): the landlord decides that, it is not a legal question.",
  complaint_about_agency: "A complaint about the agency itself, its staff or how it has handled something.",
  payment_dispute: "A payment dispute: the writer disputes or refuses a payment, a charge or a fee.",
} as const;

export type HandoverTopic = keyof typeof HANDOVER_TOPICS;

export const NO_TOPIC = "none";
export const NO_TOPIC_DEFINITION = "None of these.";

export const HAND_OVER_UNLESS_NONE_AT_LEAST = POLICY.handOverUnlessNoneAtLeast;

export type TopicProbabilities = Record<HandoverTopic | typeof NO_TOPIC, number>;

export type TopicVerdict = { handOver: false } | { handOver: true; topic: HandoverTopic | null };

export function topicVerdict(probabilities: TopicProbabilities): TopicVerdict {
  if (probabilities[NO_TOPIC] >= HAND_OVER_UNLESS_NONE_AT_LEAST) return { handOver: false };
  const topics = Object.keys(HANDOVER_TOPICS) as HandoverTopic[];
  const likeliest = topics.reduce((best, topic) => (probabilities[topic] > probabilities[best] ? topic : best));
  const topic = probabilities[likeliest] > probabilities[NO_TOPIC] ? likeliest : null;
  return { handOver: true, topic };
}
