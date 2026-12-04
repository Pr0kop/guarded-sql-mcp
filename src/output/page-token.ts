import { createHash, timingSafeEqual } from 'node:crypto';

export type PageTokenErrorKind = 'malformed' | 'other_query';

// Fixed messages: a token or a statement is never echoed back.
const MESSAGES: Record<PageTokenErrorKind, string> = {
  malformed: 'the page token is not valid',
  other_query: 'the page token belongs to a different query',
};

export class PageTokenError extends Error {
  static {
    this.prototype.name = 'PageTokenError';
  }

  constructor(readonly kind: PageTokenErrorKind) {
    super(MESSAGES[kind]);
  }
}

const TOKEN_ALPHABET = /^[A-Za-z0-9_-]+$/;
const HASH_FORMAT = /^[0-9a-f]{16}$/;

function hashSql(sql: string): string {
  return createHash('sha256').update(sql, 'utf8').digest('hex').slice(0, 16);
}

export function encodePageToken(offset: number, sql: string): string {
  return Buffer.from(JSON.stringify({ v: 1, o: offset, h: hashSql(sql) }), 'utf8').toString('base64url');
}

/** Returns the offset the token carries; throws PageTokenError. */
export function decodePageToken(token: string, sql: string): number {
  if (!TOKEN_ALPHABET.test(token)) throw new PageTokenError('malformed');
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(token, 'base64url').toString('utf8'));
  } catch {
    throw new PageTokenError('malformed');
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new PageTokenError('malformed');
  const keys = Object.keys(parsed).sort();
  if (keys.length !== 3 || keys[0] !== 'h' || keys[1] !== 'o' || keys[2] !== 'v') throw new PageTokenError('malformed');
  const { v, o, h } = parsed as { v: unknown; o: unknown; h: unknown };
  if (v !== 1 || typeof o !== 'number' || !Number.isSafeInteger(o) || o < 0) throw new PageTokenError('malformed');
  if (typeof h !== 'string' || !HASH_FORMAT.test(h)) throw new PageTokenError('malformed');
  if (!timingSafeEqual(Buffer.from(h, 'utf8'), Buffer.from(hashSql(sql), 'utf8'))) throw new PageTokenError('other_query');
  return o;
}
