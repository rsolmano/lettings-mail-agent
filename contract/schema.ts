import Ajv, { type ValidateFunction } from "ajv";
import { mailboxSchema } from "./mailbox-schemas.ts";

const ajv = new Ajv({ strict: false, allErrors: true, validateFormats: false });
ajv.addSchema(mailboxSchema);

const cache = new Map<string, ValidateFunction>();

export function schemaErrors(name: keyof typeof mailboxSchema.definitions, value: unknown): string | null {
  let validate = cache.get(name);
  if (!validate) {
    validate = ajv.compile({ $ref: `${mailboxSchema.$id}#/definitions/${name}` });
    cache.set(name, validate);
  }
  return validate(value) ? null : ajv.errorsText(validate.errors);
}
