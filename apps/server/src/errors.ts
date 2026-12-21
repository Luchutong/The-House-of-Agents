export class ServerError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

export function invalid(message: string): never {
  throw new ServerError(400, "INVALID_REQUEST", message);
}

export function missing(entity: string): never {
  throw new ServerError(404, "NOT_FOUND", `${entity} was not found`);
}
