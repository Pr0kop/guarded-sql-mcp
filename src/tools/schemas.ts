import { z } from 'zod';
import type { AuditEntry } from '../audit/audit-log.js';

// Ranges the handler checks itself (the 20,000-character SQL cap, the limit range) are left out
// here on purpose: a call rejected by schema validation never reaches the handler or the audit log.

export const describeTableInput = {
  table: z.string().min(1).max(128),
};

export const runQueryInput = {
  sql: z.string().max(1_000_000),
  limit: z.number().int().optional(),
  page_token: z.string().max(512).optional(),
};

export const listTablesOutput = {
  tables: z.array(
    z.object({
      name: z.string(),
      description: z.string(),
      row_count: z.number().int(),
    }),
  ),
};

export const describeTableOutput = {
  table: z.string(),
  description: z.string(),
  columns: z.array(
    z.object({
      name: z.string(),
      type: z.string(),
      description: z.string(),
      masking: z.string(),
    }),
  ),
  hints: z.array(z.string()),
};

export const runQueryOutput = {
  columns: z.array(z.object({ name: z.string(), type: z.string() })),
  rows: z.array(z.array(z.union([z.string(), z.number(), z.boolean(), z.null()]))),
  row_count: z.number().int(),
  truncated: z.boolean(),
  next_page_token: z.string().nullable(),
  data_notice: z.string(),
};

export type DescribeTableInput = z.infer<z.ZodObject<typeof describeTableInput>>;
export type RunQueryInput = z.infer<z.ZodObject<typeof runQueryInput>>;
export type ListTablesOutput = z.infer<z.ZodObject<typeof listTablesOutput>>;
export type DescribeTableOutput = z.infer<z.ZodObject<typeof describeTableOutput>>;
export type RunQueryOutput = z.infer<z.ZodObject<typeof runQueryOutput>>;

/** The audit entry a tool fills in while it runs; the server adds the timestamp, tool and duration. */
export type AuditDraft = Omit<AuditEntry, 'ts' | 'tool' | 'duration_ms' | 'row_count'> & { row_count?: number };

/** What a tool returns to the server: a structured result or an error message for the agent. */
export type ToolReply<T> = { structured: T } | { message: string };
