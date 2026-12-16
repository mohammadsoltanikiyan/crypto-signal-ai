import { app } from "./app";

const port = Number(process.env.API_PORT ?? 8787);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error("API_PORT must be a valid TCP port.");
}

const server = Bun.serve({
  hostname: process.env.API_HOST ?? "0.0.0.0",
  port,
  fetch: app.fetch,
});

console.info(`SignalDesk API listening on http://localhost:${server.port}`);
