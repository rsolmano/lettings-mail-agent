import { POLICY_VARIABLES } from "../rules/policy-variables.ts";

for (const name of Object.values(POLICY_VARIABLES)) delete process.env[name];
