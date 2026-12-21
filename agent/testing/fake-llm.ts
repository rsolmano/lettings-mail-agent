import {
  checkDecisionAnswers,
  checkStructuredOutput,
  type DecideRequest,
  type DecisionAnswers,
  type ExtractRequest,
  type Llm,
} from "../llm/llm.ts";

export interface FakeLlmScript {
  extract?: (request: ExtractRequest<unknown>) => unknown | Promise<unknown>;
  decide?: (request: DecideRequest) => DecisionAnswers;
}

export type FakeLlm = Llm & { extracts: ExtractRequest<unknown>[]; decisions: DecideRequest[] };

export function fakeLlm(script: FakeLlmScript = {}): FakeLlm {
  const extracts: ExtractRequest<unknown>[] = [];
  const decisions: DecideRequest[] = [];
  return {
    extracts,
    decisions,
    async extract<T>(request: ExtractRequest<T>): Promise<T> {
      extracts.push(request as ExtractRequest<unknown>);
      if (!script.extract) throw new Error(`no scripted answer for ${request.purpose}`);
      return checkStructuredOutput(request.name, request.schema, await script.extract(request as ExtractRequest<unknown>));
    },
    async decide(request: DecideRequest): Promise<DecisionAnswers> {
      decisions.push(request);
      if (!script.decide) throw new Error(`no scripted decision for ${request.purpose}`);
      return checkDecisionAnswers(request.questions, { answers: script.decide(request) });
    },
  };
}

export function choice(probabilities: Record<string, number>) {
  const [best] = Object.entries(probabilities).sort(([, a], [, b]) => b - a);
  return { type: "choice", choice: best?.[0], probabilities, confidence: best?.[1] };
}
