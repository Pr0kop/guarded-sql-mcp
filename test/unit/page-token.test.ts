import { describe, expect, it } from 'vitest';
import { PageTokenError, decodePageToken, encodePageToken } from '../../src/output/page-token.js';

const b64 = (value: unknown): string => Buffer.from(typeof value === 'string' ? value : JSON.stringify(value)).toString('base64url');
const HASH = '0123456789abcdef';

function kindOf(token: string, sql: string): string | undefined {
  try {
    decodePageToken(token, sql);
  } catch (error) {
    if (error instanceof PageTokenError) return error.kind;
    throw error;
  }
  return undefined;
}

describe('page tokens', () => {
  it('round-trips an offset for the same sql', () => {
    const token = encodePageToken(50, 'SELECT 1');
    expect(token).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(decodePageToken(token, 'SELECT 1')).toBe(50);
    expect(decodePageToken(encodePageToken(0, 'SELECT 1'), 'SELECT 1')).toBe(0);
  });

  it('rejects a token used with other sql', () => {
    const token = encodePageToken(50, 'SELECT 1');
    expect(kindOf(token, 'SELECT 2')).toBe('other_query');
    expect(kindOf(token, 'SELECT 1 ')).toBe('other_query');
    expect(kindOf(token, 'select 1')).toBe('other_query');
  });

  it('encodes the documented payload', () => {
    const payload = JSON.parse(Buffer.from(encodePageToken(7, 'SELECT 1'), 'base64url').toString('utf8')) as Record<string, unknown>;
    expect(Object.keys(payload).sort()).toEqual(['h', 'o', 'v']);
    expect(payload.v).toBe(1);
    expect(payload.o).toBe(7);
    expect(payload.h).toMatch(/^[0-9a-f]{16}$/);
  });

  it.each([
    ['garbage', 'garbage'],
    ['empty string', ''],
    ['base64url of x', b64('x')],
    ['not json object: array', b64([1, 'a'])],
    ['null', b64('null')],
    ['number', b64('5')],
    ['negative offset', b64({ v: 1, o: -1, h: HASH })],
    ['fractional offset', b64({ v: 1, o: 1.5, h: HASH })],
    ['unsafe offset', b64({ v: 1, o: 2 ** 53, h: HASH })],
    ['string offset', b64({ v: 1, o: '5', h: HASH })],
    ['wrong version', b64({ v: 2, o: 1, h: HASH })],
    ['string version', b64({ v: '1', o: 1, h: HASH })],
    ['missing hash', b64({ v: 1, o: 1 })],
    ['short hash', b64({ v: 1, o: 1, h: 'abcdef' })],
    ['uppercase hash', b64({ v: 1, o: 1, h: 'ABCDEF0123456789' })],
    ['non hex hash', b64({ v: 1, o: 1, h: 'ghijklmnopqrstuv' })],
    ['extra field', b64({ v: 1, o: 1, h: HASH, x: 1 })],
    ['nested hash', b64({ v: 1, o: 1, h: { a: HASH } })],
    ['padded base64', `${b64({ v: 1, o: 1, h: HASH })}=`],
    ['standard base64 alphabet', '+/+/'],
  ])('rejects malformed token: %s', (_label, token) => {
    expect(kindOf(token, 'SELECT 1')).toBe('malformed');
  });

  it('accepts a hand-built well-formed token only for the matching hash', () => {
    const real = JSON.parse(Buffer.from(encodePageToken(3, 'SELECT 1'), 'base64url').toString('utf8')) as { h: string };
    expect(decodePageToken(b64({ v: 1, o: 3, h: real.h }), 'SELECT 1')).toBe(3);
    expect(kindOf(b64({ v: 1, o: 3, h: HASH }), 'SELECT 1')).toBe('other_query');
  });

  it('uses fixed messages that never echo the token or the sql', () => {
    const secret = 'SELECT secret_marker_value';
    let message = '';
    try {
      decodePageToken(encodePageToken(1, 'SELECT 1'), secret);
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).not.toBe('');
    expect(message).not.toContain('secret_marker_value');
    const bad = 'tok_marker_value';
    try {
      decodePageToken(bad, 'SELECT 1');
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).not.toContain(bad);
  });

  it('has a stable name on the prototype and only the kind as own field', () => {
    let caught: unknown;
    try {
      decodePageToken('garbage', 'SELECT 1');
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(PageTokenError);
    expect((caught as Error).name).toBe('PageTokenError');
    expect(Object.keys(caught as object)).toEqual(['kind']);
  });
});
