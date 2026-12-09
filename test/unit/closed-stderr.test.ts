import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { LATEST_PROTOCOL_VERSION } from '@modelcontextprotocol/sdk/types.js';
import { expect, it } from 'vitest';

const SERVER = fileURLToPath(new URL('../../dist/server.js', import.meta.url));
// Loaded before the server: the test decides when the server process writes to stderr.
const WRITE_ON_SIGNAL = `data:text/javascript,${encodeURIComponent("process.on('SIGUSR2', () => process.stderr.write('x\\n'));")}`;

interface Reply {
  id?: number;
  result?: { tools?: Array<{ name: string }> };
}

it('keeps answering after a write to a stderr the client has closed', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gsql-stderr-'));
  // No database is needed: the calls below never connect.
  const child = spawn(process.execPath, ['--import', WRITE_ON_SIGNAL, SERVER], {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: {
      PATH: process.env.PATH ?? '',
      GSQL_DATABASE_URL: 'postgres://nobody:nothing@127.0.0.1:1/none',
      GSQL_AUDIT_LOG: join(dir, 'audit.jsonl'),
    },
  });
  child.stderr.destroy();

  const replies = new Map<number, (message: Reply) => void>();
  let exited: (code: number | null) => void = () => undefined;
  const exit = new Promise<string>((resolve) => {
    exited = (code) => resolve(`the server exited with code ${code}`);
  });
  child.on('exit', (code) => exited(code));
  createInterface({ input: child.stdout }).on('line', (line) => {
    const message = JSON.parse(line) as Reply;
    if (message.id !== undefined) replies.get(message.id)?.(message);
  });
  const request = async (id: number, method: string, params: Record<string, unknown> = {}) => {
    const reply = new Promise<Reply>((resolve) => replies.set(id, resolve));
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    return Promise.race([reply, exit]);
  };

  try {
    const init = await request(1, 'initialize', {
      protocolVersion: LATEST_PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: 'guarded-sql-stderr-test', version: '0.0.0' },
    });
    expect(typeof init).toBe('object');
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);

    child.kill('SIGUSR2');
    // The failed write is reported asynchronously; give it time to reach the process.
    await new Promise((resolve) => setTimeout(resolve, 300));

    const listed = await request(2, 'tools/list');
    expect(typeof listed, String(listed)).toBe('object');
    const names = typeof listed === 'object' ? (listed.result?.tools ?? []).map((tool) => tool.name).sort() : [];
    expect(names).toEqual(['describe_table', 'list_tables', 'run_query']);
  } finally {
    child.kill();
    rmSync(dir, { recursive: true, force: true });
  }
});
