export const MODELS = {
  understand: "anthropic/claude-opus-5.5",
  assess: "typesafe/jev-1.16",
  write: "anthropic/claude-opus-5.5",
} as const;

export const MAX_OUTPUT_TOKENS = {
  understand: 2_000,
  write: 1_200,
} as const;
