import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { NextRequest } from "next/server";
import { createTreasuryGuardMcpServer } from "@/mcp/core";

export const dynamic = "force-dynamic";

async function handleMcpRequest(req: NextRequest): Promise<Response> {
  const server = createTreasuryGuardMcpServer();
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });

  await server.connect(transport);
  try {
    return await transport.handleRequest(req);
  } finally {
    // Allow response stream to flush before closing if needed
    if (req.method === "DELETE") {
      await transport.close();
      await server.close();
    }
  }
}

export async function POST(req: NextRequest) {
  return handleMcpRequest(req);
}

export async function GET(req: NextRequest) {
  return handleMcpRequest(req);
}

export async function DELETE(req: NextRequest) {
  return handleMcpRequest(req);
}
