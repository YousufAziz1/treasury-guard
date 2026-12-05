import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import http from "node:http";
import { createTreasuryGuardMcpServer } from "./core";

async function main() {
  const args = process.argv.slice(2);
  const useHttp = args.includes("--http");

  if (useHttp) {
    const portArgIndex = args.indexOf("--port");
    const port =
      portArgIndex !== -1 && args[portArgIndex + 1]
        ? Number(args[portArgIndex + 1])
        : Number(process.env.MCP_PORT || 3001);

    const httpServer = http.createServer(async (req, res) => {
      if (req.url !== "/mcp") {
        res.statusCode = 404;
        res.end(JSON.stringify({ error: "Use /mcp endpoint" }));
        return;
      }

      const chunks: Buffer[] = [];
      for await (const chunk of req) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      const rawBody = Buffer.concat(chunks).toString("utf8");
      let parsedBody: unknown = undefined;
      if (rawBody.trim().length > 0) {
        try {
          parsedBody = JSON.parse(rawBody);
        } catch {
          res.statusCode = 400;
          res.end(JSON.stringify({ error: "Invalid JSON body" }));
          return;
        }
      }

      const server = createTreasuryGuardMcpServer();
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      });

      res.on("close", () => {
        void transport.close();
        void server.close();
      });

      await server.connect(transport);
      await transport.handleRequest(req, res, parsedBody);
    });

    httpServer.listen(port, () => {
      console.error(
        `TreasuryGuard MCP Streamable HTTP server listening on http://localhost:${port}/mcp`
      );
    });
    return;
  }

  // Default: stdio transport
  const server = createTreasuryGuardMcpServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("TreasuryGuard MCP stdio server ready");
}

main().catch((err) => {
  console.error("Fatal MCP server error:", err);
  process.exit(1);
});
