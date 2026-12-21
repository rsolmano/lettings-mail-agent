import type { ApiError } from "../contract/types.ts";

/** An error answered in the contract's shape: `{ error: { code, message } }`. */
export class ApiFailure extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly type?: string,
  ) {
    super(message);
  }

  body(): ApiError {
    return { error: { code: this.code, message: this.message, ...(this.type ? { type: this.type } : {}) } };
  }
}

export function errorResponse(status: number, code: string, message: string, type?: string): Response {
  return Response.json(new ApiFailure(status, code, message, type).body(), { status });
}
