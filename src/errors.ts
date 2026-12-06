import type { ErrorKind, MethodName } from './generated/api.js';

/** A JSON-RPC error from herdr-core, with its stable `kind` and `hint`. */
export class HcError extends Error {
  override readonly name = 'HcError';
  /** JSON-RPC error code (-32000 for most hc errors, -32602 for bad params). */
  readonly code: number;
  /** Stable machine-readable kind, e.g. `not_found`, `blocked`, `conflict`. */
  readonly kind: ErrorKind | (string & {}) | undefined;
  /** What to do about it, when hc says. */
  readonly hint: string | undefined;
  readonly data: unknown;
  readonly method: MethodName | string;

  constructor(method: string, error: { code: number; message: string; data?: unknown }) {
    super(`${method}: ${error.message}`);
    this.method = method;
    this.code = error.code;
    this.data = error.data;
    const data = (error.data ?? {}) as { kind?: unknown; hint?: unknown };
    this.kind = typeof data.kind === 'string' ? data.kind : undefined;
    this.hint = typeof data.hint === 'string' ? data.hint : undefined;
  }

  /** `err.is('not_found')`: narrow on the error kind. */
  is(kind: ErrorKind): boolean {
    return this.kind === kind;
  }
}

/** The connection to herdr-core failed or closed. */
export class HcConnectionError extends Error {
  override readonly name = 'HcConnectionError';
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
  }
}

/** The core answered with something this client cannot read. */
export class HcProtocolError extends Error {
  override readonly name = 'HcProtocolError';
}

export function isHcError(e: unknown, kind?: ErrorKind): e is HcError {
  return e instanceof HcError && (kind === undefined || e.kind === kind);
}
