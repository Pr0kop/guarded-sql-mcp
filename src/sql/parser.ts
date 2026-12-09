import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { loadModule, normalizeSync, parseSync, scanSync } from 'libpg-query';

export class SqlParseError extends Error {
  override readonly name = 'SqlParseError';
}

type ParseResult = {
  stmts?: Array<{ stmt: Record<string, unknown>; stmt_location?: number; stmt_len?: number }>;
};

type ScanToken = { start: number; end: number; text: string; tokenName: string };

let loading: Promise<void> | undefined;

async function load(): Promise<void> {
  // The bundle ships the WASM file next to itself; from source it comes from the package.
  const bundled = new URL('./libpg-query.wasm', import.meta.url);
  const path = existsSync(bundled)
    ? bundled
    : createRequire(import.meta.url).resolve('libpg-query/wasm/libpg-query.wasm');
  await loadModule({ wasm: await readFile(path) });
}

export async function initParser(): Promise<void> {
  loading ??= load();
  try {
    await loading;
  } catch (error) {
    loading = undefined;
    throw error;
  }
}

function parserCall<T>(call: () => T): T {
  try {
    return call();
  } catch (error) {
    throw new SqlParseError(error instanceof Error ? error.message : String(error), { cause: error });
  }
}

export function parseSql(sql: string): ParseResult {
  return parserCall(() => parseSync(sql) as unknown as ParseResult);
}

export function normalizeSql(sql: string): string {
  return parserCall(() => normalizeSync(sql));
}

export function scanSql(sql: string): ScanToken[] {
  return parserCall(() =>
    scanSync(sql).tokens.map(({ start, end, text, tokenName }) => ({ start, end, text, tokenName })),
  );
}
