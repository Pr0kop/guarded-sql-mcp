import { normalizeSql, scanSql } from './parser.js';

// Quoted identifiers can hold any text, so they are replaced as a whole.
function isQuotedIdentifier(text: string): boolean {
  return text.startsWith('"') || text.toLowerCase().startsWith('u&"');
}

function isComment(text: string): boolean {
  return text.startsWith('--') || text.startsWith('/*');
}

// Decided by token text: the scanner reports UNKNOWN for U&'..', B'..' and X'..'.
function isConstant(text: string): boolean {
  if (text.includes("'")) return true;
  if (text.startsWith('$')) return !/^\$\d+$/.test(text);
  return /^(\d|\.\d)/.test(text);
}

/**
 * Returns the SQL with every literal replaced and every comment dropped.
 * Throws SqlParseError when the SQL does not parse.
 */
export function redactSql(sql: string): string {
  const tokens = scanSql(normalizeSql(sql));
  let out = '';
  let previousEnd: number | undefined;
  for (const token of tokens) {
    if (isComment(token.text)) continue;
    // Offsets are UTF-8 byte offsets: only compared with each other, never used to slice.
    if (previousEnd !== undefined && token.start !== previousEnd) out += ' ';
    out += isQuotedIdentifier(token.text) ? '"?"' : isConstant(token.text) ? '?' : token.text;
    previousEnd = token.end;
  }
  return out.trim();
}
