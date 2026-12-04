import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { expect, it } from 'vitest';
import { z } from 'zod';

async function connect(): Promise<Client> {
  const server = new McpServer({ name: 'smoke', version: '0.0.0' });
  server.registerTool(
    'echo',
    {
      title: 'Echo',
      description: 'Echoes the text.',
      inputSchema: { text: z.string() },
      outputSchema: { echoed: z.string() },
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    ({ text }) => ({ content: [{ type: 'text', text }], structuredContent: { echoed: text } }),
  );
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'smoke-client', version: '0.0.0' });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return client;
}

it('registers a tool with input and output schemas and returns structuredContent in process', async () => {
  const client = await connect();
  const { tools } = await client.listTools();
  expect(tools[0]?.outputSchema).toBeDefined();
  const result = await client.callTool({ name: 'echo', arguments: { text: 'hi' } });
  expect(result.structuredContent).toEqual({ echoed: 'hi' });
  await client.close();
});

it('turns invalid input into an isError tool result', async () => {
  const client = await connect();
  const result = await client.callTool({ name: 'echo', arguments: { text: 5 } });
  expect(result.isError).toBe(true);
  await client.close();
});
