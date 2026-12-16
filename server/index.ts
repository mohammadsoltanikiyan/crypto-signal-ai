import { createServer } from "node:http";
import { app } from "./app";

const port = Number(process.env.API_PORT ?? 8787);
const host = process.env.API_HOST ?? "0.0.0.0";

if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error("API_PORT must be a valid TCP port.");
}

// Hono handles Fetch API requests; Node's native HTTP server is the runtime.
const server = createServer(async (incoming, outgoing) => {
  try {
    const requestUrl = new URL(
      incoming.url ?? "/",
      `http://${incoming.headers.host ?? "localhost"}`,
    );
    const headers = new Headers();

    for (const [key, value] of Object.entries(incoming.headers)) {
      if (value !== undefined) {
        headers.set(key, Array.isArray(value) ? value.join(", ") : value);
      }
    }

    // Use the TCP peer address for rate limiting; never trust a client-supplied
    // X-Forwarded-For header at this boundary.
    if (incoming.socket.remoteAddress) {
      headers.set("x-signaldesk-client-ip", incoming.socket.remoteAddress);
    }

    const method = incoming.method ?? "GET";
    let body: string | undefined;
    if (method !== "GET" && method !== "HEAD") {
      const chunks: Buffer[] = [];
      for await (const chunk of incoming) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      body = Buffer.concat(chunks).toString("utf8");
    }

    const request = new Request(requestUrl, {
      method,
      headers,
      ...(body ? { body, duplex: "half" as const } : {}),
    });
    const response = await app.fetch(request);
    const responseHeaders: Record<string, string> = {};
    response.headers.forEach((value, key) => {
      responseHeaders[key] = value;
    });

    outgoing.writeHead(response.status, responseHeaders);
    outgoing.end(Buffer.from(await response.arrayBuffer()));
  } catch (error) {
    console.error("[signaldesk-api]", error);
    if (!outgoing.headersSent) {
      outgoing.writeHead(500, { "content-type": "application/json; charset=utf-8" });
    }
    outgoing.end(JSON.stringify({ error: "Internal server error." }));
  }
});

server.listen(port, host, () => {
  console.info(`SignalDesk Node API listening on http://localhost:${port}`);
});
