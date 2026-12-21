export const DEFAULT_MODELS = {
  understand: "anthropic/claude-opus-5.5",
  assess: "typesafe/jev-1.16",
  write: "anthropic/claude-sonnet-5.5",
} as const;

export type ModelRole = keyof typeof DEFAULT_MODELS;

export const MODEL_ENV: Record<ModelRole, string> = {
  understand: "MODEL_UNDERSTAND",
  assess: "MODEL_ASSESS",
  write: "MODEL_WRITE",
};

export function modelsFrom(env: Record<string, string | undefined>): Record<ModelRole, string> {
  const chosen = (role: ModelRole) => env[MODEL_ENV[role]]?.trim() || DEFAULT_MODELS[role];
  return { understand: chosen("understand"), assess: chosen("assess"), write: chosen("write") };
}

export const MODELS = modelsFrom(process.env);

export const MAX_OUTPUT_TOKENS = {
  understand: 2_000,
  write: 1_200,
} as const;
