#!/usr/bin/env node
import { HUB_SERVICE_NAME, loadHubConfig } from "./config.ts";
import { createHubServer } from "./server.ts";

const config = loadHubConfig();
const server = createHubServer({ config });

server.listen(config.port, config.host, () => {
  process.stdout.write(
    JSON.stringify({
      event: "server_started",
      service: HUB_SERVICE_NAME,
      url: `http://${config.host}:${config.port}`,
      payTo: config.payTo,
      network: config.network,
      asset: config.asset,
      services: ["/bounty-radar", "/solidity-sentinel", "/token-risk"]
    }) + "\n"
  );
});

function shutdown(signal: string): void {
  process.stdout.write(JSON.stringify({ event: "server_stopping", signal }) + "\n");
  server.close(() => process.exit(0));
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
