/**
 * Minimal stdio MCP server with one tool, `cwd`, that returns its working directory.
 * It writes a line to stderr on start, like many real servers do.
 */

process.stderr.write('cwd-server: started\n');

function send(message: unknown): void {
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...(message as object) })}\n`);
}

let buffered = '';
for await (const chunk of Bun.stdin.stream().pipeThrough(new TextDecoderStream())) {
  buffered += chunk;
  const lines = buffered.split('\n');
  buffered = lines.pop() ?? '';

  for (const line of lines) {
    if (!line.trim()) continue;
    const message = JSON.parse(line);
    if (message.id === undefined) continue;

    if (message.method === 'initialize') {
      send({
        id: message.id,
        result: {
          protocolVersion: message.params.protocolVersion,
          capabilities: { tools: {} },
          serverInfo: { name: 'cwd-server', version: '1.0.0' },
        },
      });
    } else if (message.method === 'tools/list') {
      send({
        id: message.id,
        result: {
          tools: [
            { name: 'cwd', description: 'Working directory', inputSchema: { type: 'object' } },
          ],
        },
      });
    } else if (message.method === 'tools/call') {
      send({ id: message.id, result: { content: [{ type: 'text', text: process.cwd() }] } });
    } else {
      send({ id: message.id, error: { code: -32601, message: 'Method not found' } });
    }
  }
}

export {};
