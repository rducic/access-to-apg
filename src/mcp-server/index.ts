/**
 * MCP Server entry point for the Access-to-Aurora migration pipeline.
 *
 * Usage:
 *   node src/mcp-server/index.js          # stdio transport (default)
 *   node src/mcp-server/index.js --sse    # SSE transport on port 3001
 *   node src/mcp-server/index.js --sse --port 8080  # SSE on custom port
 *
 * MCP Client Configuration (stdio):
 * {
 *   "mcpServers": {
 *     "access-to-postgres": {
 *       "command": "node",
 *       "args": ["src/mcp-server/index.js"],
 *       "env": { "AWS_REGION": "us-east-1" }
 *     }
 *   }
 * }
 */

import { startStdioServer, startSseServer } from './server.js';

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const useSse = args.includes('--sse');

  if (useSse) {
    const portIndex = args.indexOf('--port');
    const port = portIndex !== -1 ? parseInt(args[portIndex + 1], 10) : 3001;
    await startSseServer(port);
  } else {
    await startStdioServer();
  }
}

main().catch((err) => {
  console.error('Fatal error starting MCP server:', err);
  process.exit(1);
});
