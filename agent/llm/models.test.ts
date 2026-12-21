import { expect, test } from "bun:test";
import { DEFAULT_MODELS, modelsFrom } from "./models.ts";

test("uses the default model for each role unless the environment names another", () => {
  expect(modelsFrom({})).toEqual({ ...DEFAULT_MODELS });
  expect(modelsFrom({ MODEL_WRITE: " anthropic/claude-haiku-5.5 ", MODEL_UNDERSTAND: "" })).toEqual({
    ...DEFAULT_MODELS,
    write: "anthropic/claude-haiku-5.5",
  });
});
