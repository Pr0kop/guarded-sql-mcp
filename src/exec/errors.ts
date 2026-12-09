import { MAX_COLUMNS } from '../limits.js';

// These errors never carry the original driver error: it can hold the connection URL,
// the host, or row values in its detail, where and hint fields. The name lives on the
// prototype, so an instance has no own enumerable fields beyond the documented ones.

export class DeadlineExceededError extends Error {
  static {
    this.prototype.name = 'DeadlineExceededError';
  }

  constructor() {
    super('the query did not finish before the deadline');
  }
}

export class ConnectionError extends Error {
  static {
    this.prototype.name = 'ConnectionError';
  }

  constructor() {
    super('connection failed');
  }
}

/** No free connection: the role's connection limit or the server's own limit is reached (SQLSTATE 53300). */
export class ConnectionLimitError extends Error {
  static {
    this.prototype.name = 'ConnectionLimitError';
  }

  constructor() {
    super('no free connection: the connection limit of the role or the server is reached');
  }
}

/** A server error: the PostgreSQL primary message and SQLSTATE only. */
export class DatabaseError extends Error {
  static {
    this.prototype.name = 'DatabaseError';
  }

  constructor(
    message: string,
    readonly code: string,
  ) {
    super(message);
  }
}

export class TooManyColumnsError extends Error {
  static {
    this.prototype.name = 'TooManyColumnsError';
  }

  constructor(readonly columns: number) {
    super(`the query returns ${columns} columns; at most ${MAX_COLUMNS} are allowed`);
  }
}
