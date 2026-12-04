import { describe, expect, it, vi } from 'vitest';

vi.mock('../../src/sql/redact.js', () => ({
  redactSql: () => {
    throw new TypeError('unexpected failure');
  },
}));

describe('sqlAuditFields', () => {
  it('propagates errors that are not parse errors', async () => {
    const { sqlAuditFields } = await import('../../src/audit/audit-log.js');
    expect(() => sqlAuditFields('SELECT 1', Buffer.from('k'.repeat(32)))).toThrow(TypeError);
  });
});
