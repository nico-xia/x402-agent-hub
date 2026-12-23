import assert from "node:assert/strict";
import { describe, it } from "node:test";
import apiEntry from "../api/index.ts";
import { DEFAULT_PAY_TO, loadHubConfig } from "../src/config.ts";
import { createHubHandler } from "../src/hub-handler.ts";
import { createHubServer } from "../src/server.ts";
import workerEntry from "../src/worker.ts";
import type { FetchLike } from "../src/services/bounty-radar/types.ts";

const BASE_URL = "https://hub.example.test";

const VULNERABLE_SOLIDITY = [
  "pragma solidity ^0.8.20;",
  "contract Vault {",
  "  mapping(address => uint256) public balances;",
  "  function withdraw() external {",
  "    uint256 bal = balances[msg.sender];",
  "    (bool ok, ) = msg.sender.call{value: bal}(\"\");",
  "    require(ok);",
  "    balances[msg.sender] = 0;",
  "  }",
  "}"
].join("\n");

function encodeB64Json(obj: unknown): string {
  return Buffer.from(JSON.stringify(obj), "utf8").toString("base64");
}

function createMockPaymentHeader(nonce = "0x" + "11".repeat(32)): string {
  return encodeB64Json({
    x402Version: 2,
    scheme: "exact",
    network: "eip155:8453",
    payload: {
      signature: "0x" + "aa".repeat(65),
      authorization: {
        from: "0x1111111111111111111111111111111111111111",
        to: DEFAULT_PAY_TO,
        value: "100000",
        nonce
      }
    }
  });
}

function createMockFetch(): FetchLike {
  return async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;

    // Mock x402 facilitator verify & settle
    if (url.includes("/verify")) {
      return new Response(JSON.stringify({ isValid: true, payer: "0x1111111111111111111111111111111111111111" }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    }
    if (url.includes("/settle")) {
      return new Response(
        JSON.stringify({
          success: true,
          transaction: "0x" + "bb".repeat(32),
          network: "eip155:8453",
          payer: "0x1111111111111111111111111111111111111111"
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }

    // Mock Immunefi / GitHub upstreams for Bounty Radar
    if (url.includes("immunefi")) {
      return new Response(
        JSON.stringify([
          {
            id: "mock-immunefi-1",
            project: "MockProtocol",
            slug: "mockprotocol",
            maxBounty: 50000,
            kyc: false,
            ecosystem: ["Base", "Ethereum"],
            programType: ["Smart Contract"],
            updatedDate: new Date().toISOString()
          }
        ]),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }
    if (url.includes("api.github.com")) {
      return new Response(JSON.stringify({ items: [] }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    }

    // Mock EVM JSON-RPC for Token Risk API
    if (init?.method === "POST" && typeof init.body === "string") {
      const body = JSON.parse(init.body) as { id?: number; method?: string; params?: unknown[] };
      if (body.method === "eth_getCode") {
        // Minimal non-empty runtime bytecode with no selfdestruct
        return new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id ?? 1, result: "0x60806040526004361061001e5700" }), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        });
      }
      if (body.method === "eth_getStorageAt") {
        return new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id ?? 1, result: "0x" + "00".repeat(32) }), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        });
      }
      if (body.method === "eth_call") {
        return new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id ?? 1, result: "0x" }), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        });
      }
    }

    return new Response(JSON.stringify({ error: "unmocked", url }), { status: 404 });
  };
}

describe("x402-agent-hub end-to-end", () => {
  const config = loadHubConfig({ PUBLIC_BASE_URL: BASE_URL });
  const handler = createHubHandler({ config, fetchFn: createMockFetch() });

  it("serves GET / and GET /health with 3-service catalog and unified Base USDC payTo", async () => {
    const rootRes = await handler(new Request(`${BASE_URL}/`));
    assert.equal(rootRes.status, 200);
    const root = (await rootRes.json()) as Record<string, unknown>;
    assert.equal(root.service, "x402-agent-hub");
    assert.equal(root.mcpToolCount, 12);
    assert.equal((root.payment as Record<string, unknown>).payTo, DEFAULT_PAY_TO);
    assert.equal((root.payment as Record<string, unknown>).network, "eip155:8453");
    assert.equal((root.services as unknown[]).length, 3);

    const healthRes = await handler(new Request(`${BASE_URL}/health`));
    assert.equal(healthRes.status, 200);
    const health = (await healthRes.json()) as Record<string, unknown>;
    assert.equal(health.status, "ok");
    assert.equal((health.services as unknown[]).length, 3);
  });

  it("serves unified /.well-known/x402 aggregating all 4 paid endpoints with Bazaar extensions", async () => {
    const res = await handler(new Request(`${BASE_URL}/.well-known/x402`));
    assert.equal(res.status, 200);
    const doc = (await res.json()) as {
      payment: { payTo: string; network: string };
      resources: Array<{
        path: string;
        method: string;
        priceUsdc: string;
        priceAtomic: string;
        accepts: Array<{ resource: string; payTo: string; maxAmountRequired: string }>;
        extensions: { bazaar?: unknown };
      }>;
    };

    assert.equal(doc.payment.payTo, DEFAULT_PAY_TO);
    assert.equal(doc.payment.network, "eip155:8453");
    assert.equal(doc.resources.length, 4);

    const expected = [
      { path: "/bounty-radar/v1/bounties/verified", method: "GET", priceAtomic: "50000" },
      { path: "/bounty-radar/v1/bounties/search", method: "GET", priceAtomic: "20000" },
      { path: "/solidity-sentinel/v1/scan/full", method: "POST", priceAtomic: "100000" },
      { path: "/token-risk/v1/risk/full", method: "POST", priceAtomic: "30000" }
    ];

    for (const exp of expected) {
      const found = doc.resources.find((r) => r.path === exp.path);
      assert.ok(found, `Missing resource ${exp.path}`);
      assert.equal(found.method, exp.method);
      assert.equal(found.priceAtomic, exp.priceAtomic);
      assert.equal(found.accepts[0].payTo, DEFAULT_PAY_TO);
      assert.equal(found.accepts[0].resource, `${BASE_URL}${exp.path}`);
      assert.ok(found.extensions?.bazaar, `Missing bazaar extension for ${exp.path}`);
    }
  });

  it("serves merged OpenAPI 3.1.0 document with valid prefixed paths and schema refs", async () => {
    const res = await handler(new Request(`${BASE_URL}/openapi.json`));
    assert.equal(res.status, 200);
    const spec = (await res.json()) as {
      openapi: string;
      paths: Record<string, unknown>;
      components: { schemas: Record<string, unknown> };
    };

    assert.equal(spec.openapi, "3.1.0");
    assert.ok(spec.paths["/.well-known/x402"]);
    assert.ok(spec.paths["/mcp"]);
    assert.ok(spec.paths["/bounty-radar/v1/bounties/verified"]);
    assert.ok(spec.paths["/bounty-radar/v1/bounties/search"]);
    assert.ok(spec.paths["/solidity-sentinel/v1/scan/full"]);
    assert.ok(spec.paths["/token-risk/v1/risk/full"]);

    // Verify every $ref inside paths resolves to components.schemas
    const refs: string[] = [];
    const collectRefs = (node: unknown): void => {
      if (Array.isArray(node)) {
        node.forEach(collectRefs);
      } else if (node && typeof node === "object") {
        for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
          if (k === "$ref" && typeof v === "string") refs.push(v);
          else collectRefs(v);
        }
      }
    };
    collectRefs(spec.paths);
    assert.ok(refs.length > 0);
    for (const ref of refs) {
      assert.ok(ref.startsWith("#/components/schemas/"));
      const schemaName = ref.slice("#/components/schemas/".length);
      assert.ok(spec.components.schemas[schemaName], `Unresolved schema ref: ${ref}`);
    }
  });

  it("serves unified MCP server card and POST /mcp across all 12 tools", async () => {
    const cardRes = await handler(new Request(`${BASE_URL}/.well-known/mcp/server-card.json`));
    assert.equal(cardRes.status, 200);
    const card = (await cardRes.json()) as { tools: Array<{ name: string }>; transport: { endpoint: string } };
    assert.equal(card.tools.length, 12);
    assert.equal(card.transport.endpoint, `${BASE_URL}/mcp`);

    const listRes = await handler(
      new Request(`${BASE_URL}/mcp`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" })
      })
    );
    assert.equal(listRes.status, 200);
    const listRpc = (await listRes.json()) as { result: { tools: Array<{ name: string }> } };
    assert.equal(listRpc.result.tools.length, 12);

    // Call free tools from each of the 3 services via unified /mcp
    const rulesRes = await handler(
      new Request(`${BASE_URL}/mcp`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: { name: "solidity_sentinel_rules", arguments: {} }
        })
      })
    );
    assert.equal(rulesRes.status, 200);
    const rulesRpc = (await rulesRes.json()) as { result: { content: Array<{ text: string }> } };
    assert.ok(rulesRpc.result.content[0].text.includes("SWC-"));

    const chainsRes = await handler(
      new Request(`${BASE_URL}/mcp`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 3,
          method: "tools/call",
          params: { name: "token_risk_chains", arguments: {} }
        })
      })
    );
    assert.equal(chainsRes.status, 200);
    const chainsRpc = (await chainsRes.json()) as { result: { content: Array<{ text: string }> } };
    assert.ok(chainsRpc.result.content[0].text.includes("xlayer"));

    // Call paid tool without payment via unified /mcp -> returns 402 with prefixed resource URL
    const unpaidRes = await handler(
      new Request(`${BASE_URL}/mcp`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 4,
          method: "tools/call",
          params: { name: "solidity_scan_full", arguments: { source: VULNERABLE_SOLIDITY } }
        })
      })
    );
    assert.equal(unpaidRes.status, 200);
    const unpaidRpc = (await unpaidRes.json()) as { result: { isError: boolean; content: Array<{ text: string }> } };
    assert.equal(unpaidRpc.result.isError, true);
    const unpaidPayload = JSON.parse(unpaidRpc.result.content[0].text) as {
      status: number;
      accepts: Array<{ resource: string }>;
    };
    assert.equal(unpaidPayload.status, 402);
    assert.equal(unpaidPayload.accepts[0].resource, `${BASE_URL}/solidity-sentinel/v1/scan/full`);
  });

  it("routes /bounty-radar/* for free preview, 402 challenge, and settled 200 response", async () => {
    const previewRes = await handler(new Request(`${BASE_URL}/bounty-radar/v1/bounties/preview`));
    assert.equal(previewRes.status, 200);
    const preview = (await previewRes.json()) as { upgrade: { verifiedEndpoint: string } };
    assert.equal(preview.upgrade.verifiedEndpoint, `${BASE_URL}/bounty-radar/v1/bounties/verified`);

    const unpaidRes = await handler(new Request(`${BASE_URL}/bounty-radar/v1/bounties/verified`));
    assert.equal(unpaidRes.status, 402);
    assert.ok(unpaidRes.headers.get("PAYMENT-REQUIRED"));
    const unpaidBody = (await unpaidRes.json()) as { accepts: Array<{ resource: string; maxAmountRequired: string; payTo: string }> };
    assert.equal(unpaidBody.accepts[0].resource, `${BASE_URL}/bounty-radar/v1/bounties/verified`);
    assert.equal(unpaidBody.accepts[0].maxAmountRequired, "50000");
    assert.equal(unpaidBody.accepts[0].payTo, DEFAULT_PAY_TO);

    const paidRes = await handler(
      new Request(`${BASE_URL}/bounty-radar/v1/bounties/search?q=mock`, {
        headers: { "X-PAYMENT": createMockPaymentHeader("0x" + "22".repeat(32)) }
      })
    );
    assert.equal(paidRes.status, 200);
    assert.ok(paidRes.headers.get("X-PAYMENT-RESPONSE"));
  });

  it("routes /solidity-sentinel/* for free preview, 402 challenge, and settled 200 response", async () => {
    const previewRes = await handler(
      new Request(`${BASE_URL}/solidity-sentinel/v1/scan/preview`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ source: VULNERABLE_SOLIDITY, filename: "Vault.sol" })
      })
    );
    assert.equal(previewRes.status, 200);
    const preview = (await previewRes.json()) as { securityScore: number; upgrade: { fullScanEndpoint: string } };
    assert.ok(typeof preview.securityScore === "number");
    assert.equal(preview.upgrade.fullScanEndpoint, `${BASE_URL}/solidity-sentinel/v1/scan/full`);

    const unpaidRes = await handler(
      new Request(`${BASE_URL}/solidity-sentinel/v1/scan/full`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ source: VULNERABLE_SOLIDITY, filename: "Vault.sol" })
      })
    );
    assert.equal(unpaidRes.status, 402);
    const unpaidBody = (await unpaidRes.json()) as { accepts: Array<{ resource: string; maxAmountRequired: string; payTo: string }> };
    assert.equal(unpaidBody.accepts[0].resource, `${BASE_URL}/solidity-sentinel/v1/scan/full`);
    assert.equal(unpaidBody.accepts[0].maxAmountRequired, "100000");
    assert.equal(unpaidBody.accepts[0].payTo, DEFAULT_PAY_TO);

    const paidRes = await handler(
      new Request(`${BASE_URL}/solidity-sentinel/v1/scan/full`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-PAYMENT": createMockPaymentHeader("0x" + "33".repeat(32))
        },
        body: JSON.stringify({ source: VULNERABLE_SOLIDITY, filename: "Vault.sol" })
      })
    );
    assert.equal(paidRes.status, 200);
    const paidBody = (await paidRes.json()) as { findings: unknown[]; paymentReceipt: { settled: boolean } };
    assert.ok(paidBody.findings.length > 0);
    assert.equal(paidBody.paymentReceipt.settled, true);
  });

  it("routes /token-risk/* for free preview, 402 challenge, and settled 200 response", async () => {
    const previewRes = await handler(
      new Request(`${BASE_URL}/token-risk/v1/risk/preview`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chain: "base", address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" })
      })
    );
    assert.equal(previewRes.status, 200);
    const preview = (await previewRes.json()) as { isContract: boolean; upgrade: { fullRiskEndpoint: string } };
    assert.equal(preview.isContract, true);
    assert.equal(preview.upgrade.fullRiskEndpoint, `${BASE_URL}/token-risk/v1/risk/full`);

    const unpaidRes = await handler(
      new Request(`${BASE_URL}/token-risk/v1/risk/full`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chain: "base", address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" })
      })
    );
    assert.equal(unpaidRes.status, 402);
    const unpaidBody = (await unpaidRes.json()) as { accepts: Array<{ resource: string; maxAmountRequired: string; payTo: string }> };
    assert.equal(unpaidBody.accepts[0].resource, `${BASE_URL}/token-risk/v1/risk/full`);
    assert.equal(unpaidBody.accepts[0].maxAmountRequired, "30000");
    assert.equal(unpaidBody.accepts[0].payTo, DEFAULT_PAY_TO);

    const paidRes = await handler(
      new Request(`${BASE_URL}/token-risk/v1/risk/full`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-PAYMENT": createMockPaymentHeader("0x" + "44".repeat(32))
        },
        body: JSON.stringify({ chain: "base", address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" })
      })
    );
    assert.equal(paidRes.status, 200);
    const paidBody = (await paidRes.json()) as { chain: string; paymentReceipt: { settled: boolean } };
    assert.equal(paidBody.chain, "base");
    assert.equal(paidBody.paymentReceipt.settled, true);
  });

  it("works through Cloudflare Worker, Vercel, and Node HTTP server adapters", async () => {
    const workerRes = await workerEntry.fetch(new Request(`${BASE_URL}/health`), {});
    assert.equal(workerRes.status, 200);

    const vercelRes = await apiEntry.fetch(new Request(`${BASE_URL}/.well-known/x402`));
    assert.equal(vercelRes.status, 200);

    const server = createHubServer({ config, fetchFn: createMockFetch() });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    try {
      const addr = server.address();
      assert.ok(addr && typeof addr === "object");
      const localRes = await fetch(`http://127.0.0.1:${addr.port}/health`);
      assert.equal(localRes.status, 200);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
