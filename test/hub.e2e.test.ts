import assert from "node:assert/strict";
import fs from "node:fs";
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

    // Mock DeFiLlama yields & coins upstreams for DeFi Pulse
    if (url.includes("yields.llama.fi/pools")) {
      return new Response(
        JSON.stringify({
          status: "success",
          data: [
            {
              pool: "morpho-base-usdc",
              chain: "Base",
              project: "morpho-blue",
              symbol: "USDC",
              tvlUsd: 45_000_000,
              apy: 11.25,
              apyBase: 8.25,
              apyReward: 3.0,
              stablecoin: true,
              ilRisk: "no",
              exposure: "single",
              poolMeta: "Steakhouse"
            },
            {
              pool: "aave-base-usdc",
              chain: "Base",
              project: "aave-v3",
              symbol: "USDC",
              tvlUsd: 120_000_000,
              apy: 7.4,
              apyBase: 7.4,
              apyReward: 0,
              stablecoin: true,
              ilRisk: "no",
              exposure: "single",
              poolMeta: null
            },
            {
              pool: "aero-base-weth-usdc",
              chain: "Base",
              project: "aerodrome",
              symbol: "WETH-USDC",
              tvlUsd: 80_000_000,
              apy: 38.5,
              apyBase: 12.0,
              apyReward: 26.5,
              stablecoin: false,
              ilRisk: "yes",
              exposure: "multi",
              poolMeta: null
            },
            {
              pool: "tiny-base-usdc",
              chain: "Base",
              project: "micro-vault",
              symbol: "USDC",
              tvlUsd: 50_000,
              apy: 99.0,
              apyBase: 99.0,
              apyReward: 0,
              stablecoin: true,
              ilRisk: "no",
              exposure: "single",
              poolMeta: null
            },
            {
              pool: "aave-eth-usdc",
              chain: "Ethereum",
              project: "aave-v3",
              symbol: "USDC",
              tvlUsd: 900_000_000,
              apy: 5.8,
              apyBase: 5.8,
              apyReward: 0,
              stablecoin: true,
              ilRisk: "no",
              exposure: "single",
              poolMeta: null
            }
          ]
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }

    if (url.includes("coins.llama.fi/prices/current/")) {
      const ts = 1766448000;
      return new Response(
        JSON.stringify({
          coins: {
            "coingecko:ethereum": { decimals: 18, symbol: "ETH", price: 3450.5, timestamp: ts, confidence: 0.99 },
            "coingecko:bitcoin": { decimals: 8, symbol: "BTC", price: 98500.25, timestamp: ts, confidence: 0.99 },
            "coingecko:usd-coin": { decimals: 6, symbol: "USDC", price: 1.0, timestamp: ts, confidence: 0.99 },
            "coingecko:solana": { decimals: 9, symbol: "SOL", price: 195.4, timestamp: ts, confidence: 0.99 },
            "coingecko:stellar": { decimals: 7, symbol: "XLM", price: 0.42, timestamp: ts, confidence: 0.99 },
            "coingecko:okb": { decimals: 18, symbol: "OKB", price: 52.1, timestamp: ts, confidence: 0.99 },
            "base:0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913": { decimals: 6, symbol: "USDC", price: 0.9999, timestamp: ts, confidence: 0.99 }
          }
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }

    // Mock Polymarket Gamma API markets upstream
    if (url.includes("gamma-api.polymarket.com/markets")) {
      return new Response(
        JSON.stringify([
          {
            id: "pm-btc-150k",
            slug: "will-bitcoin-hit-150k-in-2026",
            question: "Will Bitcoin hit $150k in 2026?",
            category: "Crypto",
            outcomes: JSON.stringify(["Yes", "No"]),
            outcomePrices: JSON.stringify(["0.64", "0.36"]),
            volume24hr: 2_450_000,
            volumeNum: 12_500_000,
            liquidityNum: 850_000,
            bestBid: 0.63,
            bestAsk: 0.65,
            spread: 0.02,
            lastTradePrice: 0.64,
            oneDayPriceChange: 0.05,
            endDate: "2026-12-31T23:59:59Z",
            active: true,
            closed: false
          },
          {
            id: "pm-fed-cut",
            slug: "fed-rate-cut-q1-2027",
            question: "Will the Fed cut rates in Q1 2027?",
            category: "Macro",
            outcomes: JSON.stringify(["Yes", "No"]),
            outcomePrices: JSON.stringify(["0.55", "0.49"]),
            volume24hr: 1_800_000,
            volumeNum: 9_100_000,
            liquidityNum: 1_200_000,
            bestBid: 0.53,
            bestAsk: 0.57,
            spread: 0.04,
            lastTradePrice: 0.55,
            oneDayPriceChange: -0.02,
            endDate: "2027-03-31T23:59:59Z",
            active: true,
            closed: false
          },
          {
            id: "pm-eth-etf",
            slug: "ethereum-staking-etf-approved",
            question: "Will Ethereum staking ETF be approved in 2027?",
            category: "Crypto",
            outcomes: JSON.stringify(["Yes", "No"]),
            outcomePrices: JSON.stringify(["0.72", "0.28"]),
            volume24hr: 950_000,
            volumeNum: 4_300_000,
            liquidityNum: 320_000,
            bestBid: 0.71,
            bestAsk: 0.73,
            spread: 0.02,
            lastTradePrice: 0.72,
            oneDayPriceChange: 0.03,
            endDate: "2027-06-30T23:59:59Z",
            active: true,
            closed: false
          },
          {
            id: "pm-small-illiquid",
            slug: "micro-bitcoin-niche-market",
            question: "Will Bitcoin dominance exceed 70% this week?",
            category: "Crypto",
            outcomes: JSON.stringify(["Yes", "No"]),
            outcomePrices: JSON.stringify(["0.12", "0.85"]),
            volume24hr: 15_000,
            volumeNum: 40_000,
            liquidityNum: 8_000,
            bestBid: 0.09,
            bestAsk: 0.16,
            spread: 0.07,
            lastTradePrice: 0.12,
            oneDayPriceChange: 0.01,
            endDate: "2026-12-30T23:59:59Z",
            active: true,
            closed: false
          }
        ]),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }

    // Mock EVM JSON-RPC for Token Risk API & DeFi Pulse gas preview
    if (init?.method === "POST" && typeof init.body === "string") {
      const body = JSON.parse(init.body) as { id?: number; method?: string; params?: unknown[] };
      if (body.method === "eth_gasPrice") {
        const gasHex = url.includes("base") ? "0x4c4b40" : "0x3b9aca00"; // 0.005 Gwei on Base, 1.0 Gwei on Ethereum
        return new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id ?? 1, result: gasHex }), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        });
      }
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

  it("serves GET / and GET /health with 5-service catalog and unified Base USDC payTo", async () => {
    const rootRes = await handler(new Request(`${BASE_URL}/`));
    assert.equal(rootRes.status, 200);
    const root = (await rootRes.json()) as Record<string, unknown>;
    assert.equal(root.service, "x402-agent-hub");
    assert.equal(root.version, "1.2.0");
    assert.equal(root.mcpToolCount, 18);
    assert.equal((root.payment as Record<string, unknown>).payTo, DEFAULT_PAY_TO);
    assert.equal((root.payment as Record<string, unknown>).network, "eip155:8453");
    assert.equal((root.services as unknown[]).length, 5);

    const healthRes = await handler(new Request(`${BASE_URL}/health`));
    assert.equal(healthRes.status, 200);
    const health = (await healthRes.json()) as Record<string, unknown>;
    assert.equal(health.status, "ok");
    assert.equal((health.services as unknown[]).length, 5);

    // Verify /llms.txt and /.well-known/agents.json include polymarket-intel and valid payTo
    const llmsRes = await handler(new Request(`${BASE_URL}/llms.txt`));
    assert.equal(llmsRes.status, 200);
    const llmsText = await llmsRes.text();
    assert.ok(llmsText.includes("18-tool") || llmsText.includes("18 tools"));
    assert.ok(llmsText.includes("/polymarket-intel/v1/markets/trending"));
    assert.ok(llmsText.includes("/polymarket-intel/v1/markets/search"));

    const agentsRes = await handler(new Request(`${BASE_URL}/.well-known/agents.json`));
    assert.equal(agentsRes.status, 200);
    const agentsJson = (await agentsRes.json()) as { version: string; payment: { payTo: string }; services: unknown[] };
    assert.equal(agentsJson.version, "1.2.0");
    assert.equal(agentsJson.payment.payTo, DEFAULT_PAY_TO);
    assert.equal(agentsJson.services.length, 5);

    // Verify server.json version 1.2.0 and description <= 100 chars
    const serverJson = JSON.parse(fs.readFileSync(new URL("../server.json", import.meta.url), "utf8")) as {
      version: string;
      description: string;
    };
    assert.equal(serverJson.version, "1.2.0");
    assert.ok(serverJson.description.length <= 100, `server.json description too long: ${serverJson.description.length}`);
  });

  it("serves unified /.well-known/x402 aggregating all 8 paid endpoints with Bazaar extensions", async () => {
    const res = await handler(new Request(`${BASE_URL}/.well-known/x402`));
    assert.equal(res.status, 200);
    const doc = (await res.json()) as {
      x402Version: number;
      payment: { payTo: string; network: string };
      resources: Array<{
        path: string;
        method: string;
        priceUsdc: string;
        priceAtomic: string;
        accepts: Array<{ resource: string; payTo: string; amount: string; maxAmountRequired: string }>;
        extensions: { bazaar?: unknown };
      }>;
    };

    assert.equal(doc.x402Version, 2);
    assert.equal(doc.payment.payTo, DEFAULT_PAY_TO);
    assert.equal(doc.payment.network, "eip155:8453");
    assert.equal(doc.resources.length, 8);

    const expected = [
      { path: "/bounty-radar/v1/bounties/verified", method: "GET", priceAtomic: "50000" },
      { path: "/bounty-radar/v1/bounties/search", method: "GET", priceAtomic: "20000" },
      { path: "/solidity-sentinel/v1/scan/full", method: "POST", priceAtomic: "100000" },
      { path: "/token-risk/v1/risk/full", method: "POST", priceAtomic: "30000" },
      { path: "/defi-pulse/v1/yields/top", method: "GET", priceAtomic: "10000" },
      { path: "/defi-pulse/v1/prices", method: "GET", priceAtomic: "10000" },
      { path: "/polymarket-intel/v1/markets/trending", method: "GET", priceAtomic: "10000" },
      { path: "/polymarket-intel/v1/markets/search", method: "GET", priceAtomic: "10000" }
    ];

    for (const exp of expected) {
      const found = doc.resources.find((r) => r.path === exp.path);
      assert.ok(found, `Missing resource ${exp.path}`);
      assert.equal(found.method, exp.method);
      assert.equal(found.priceAtomic, exp.priceAtomic);
      assert.equal(found.accepts[0].payTo, DEFAULT_PAY_TO);
      assert.equal(found.accepts[0].amount, exp.priceAtomic);
      assert.equal(found.accepts[0].maxAmountRequired, exp.priceAtomic);
      assert.equal(found.accepts[0].resource, `${BASE_URL}${exp.path}`);
      assert.ok(found.extensions?.bazaar, `Missing bazaar extension for ${exp.path}`);
    }
  });

  it("serves merged OpenAPI 3.1.0 document with valid prefixed paths and schema refs", async () => {
    const res = await handler(new Request(`${BASE_URL}/openapi.json`));
    assert.equal(res.status, 200);
    const spec = (await res.json()) as {
      openapi: string;
      info: { version: string; contact?: { name?: string; url?: string; email?: string } };
      paths: Record<string, unknown>;
      components: { schemas: Record<string, unknown> };
    };

    assert.equal(spec.openapi, "3.1.0");
    assert.equal(spec.info.version, "1.2.0");
    assert.equal(spec.info.contact?.name, "nico-xia");
    assert.equal(spec.info.contact?.url, "https://github.com/nico-xia/x402-agent-hub");
    assert.equal(spec.info.contact?.email, "372407961+nico-xia@users.noreply.github.com");
    assert.ok(spec.paths["/.well-known/x402"]);
    assert.ok(spec.paths["/mcp"]);
    assert.ok(spec.paths["/bounty-radar/v1/bounties/verified"]);
    assert.ok(spec.paths["/bounty-radar/v1/bounties/search"]);
    assert.ok(spec.paths["/solidity-sentinel/v1/scan/full"]);
    assert.ok(spec.paths["/token-risk/v1/risk/full"]);
    assert.ok(spec.paths["/defi-pulse/v1/gas/preview"]);
    assert.ok(spec.paths["/defi-pulse/v1/yields/top"]);
    assert.ok(spec.paths["/defi-pulse/v1/prices"]);
    assert.ok(spec.paths["/polymarket-intel/v1/markets/preview"]);
    assert.ok(spec.paths["/polymarket-intel/v1/markets/trending"]);
    assert.ok(spec.paths["/polymarket-intel/v1/markets/search"]);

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

  it("serves unified MCP server card and POST /mcp across all 18 tools", async () => {
    const cardRes = await handler(new Request(`${BASE_URL}/.well-known/mcp/server-card.json`));
    assert.equal(cardRes.status, 200);
    const card = (await cardRes.json()) as { tools: Array<{ name: string }>; transport: { endpoint: string } };
    assert.equal(card.tools.length, 18);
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
    assert.equal(listRpc.result.tools.length, 18);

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

    // Call new DeFi Pulse MCP tools (free gas preview, unpaid 402 yields, paid 200 prices)
    const gasMcpRes = await handler(
      new Request(`${BASE_URL}/mcp`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 5,
          method: "tools/call",
          params: { name: "defi_pulse_gas_preview", arguments: {} }
        })
      })
    );
    assert.equal(gasMcpRes.status, 200);
    const gasMcpRpc = (await gasMcpRes.json()) as { result: { content: Array<{ text: string }> } };
    const gasData = JSON.parse(gasMcpRpc.result.content[0].text) as { chains: { ethereum: { gasPriceGwei: number }; base: { gasPriceGwei: number } } };
    assert.equal(gasData.chains.ethereum.gasPriceGwei, 1);
    assert.equal(gasData.chains.base.gasPriceGwei, 0.005);

    const unpaidYieldsMcpRes = await handler(
      new Request(`${BASE_URL}/mcp`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 6,
          method: "tools/call",
          params: { name: "defi_pulse_yields_top", arguments: { chain: "Base" } }
        })
      })
    );
    assert.equal(unpaidYieldsMcpRes.status, 200);
    const unpaidYieldsRpc = (await unpaidYieldsMcpRes.json()) as { result: { isError: boolean; content: Array<{ text: string }> } };
    assert.equal(unpaidYieldsRpc.result.isError, true);
    const unpaidYieldsPayload = JSON.parse(unpaidYieldsRpc.result.content[0].text) as { status: number; x402Version: number; accepts: Array<{ resource: string; amount: string }> };
    assert.equal(unpaidYieldsPayload.status, 402);
    assert.equal(unpaidYieldsPayload.x402Version, 2);
    assert.equal(unpaidYieldsPayload.accepts[0].resource, `${BASE_URL}/defi-pulse/v1/yields/top`);
    assert.equal(unpaidYieldsPayload.accepts[0].amount, "10000");

    const paidPricesMcpRes = await handler(
      new Request(`${BASE_URL}/mcp`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 7,
          method: "tools/call",
          params: {
            name: "defi_pulse_prices",
            arguments: { x_payment: createMockPaymentHeader("0x" + "55".repeat(32)), coins: "ETH,BTC,OKB" }
          }
        })
      })
    );
    assert.equal(paidPricesMcpRes.status, 200);
    const paidPricesRpc = (await paidPricesMcpRes.json()) as { result: { isError?: boolean; content: Array<{ text: string }> } };
    assert.notEqual(paidPricesRpc.result.isError, true);
    const paidPricesData = JSON.parse(paidPricesRpc.result.content[0].text) as { foundCount: number; pricesByInput: Record<string, { priceUsd: number }> };
    assert.equal(paidPricesData.foundCount, 3);
    assert.equal(paidPricesData.pricesByInput.ETH.priceUsd, 3450.5);

    // Call Polymarket Intel MCP tools (free preview, unpaid 402 trending, paid 200 search)
    const pmPreviewMcpRes = await handler(
      new Request(`${BASE_URL}/mcp`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 8,
          method: "tools/call",
          params: { name: "polymarket_markets_preview", arguments: {} }
        })
      })
    );
    assert.equal(pmPreviewMcpRes.status, 200);
    const pmPreviewRpc = (await pmPreviewMcpRes.json()) as { result: { content: Array<{ text: string }> } };
    const pmPreviewData = JSON.parse(pmPreviewRpc.result.content[0].text) as { items: Array<{ id: string }> };
    assert.equal(pmPreviewData.items.length, 3);
    assert.equal(pmPreviewData.items[0].id, "pm-btc-150k");

    const pmUnpaidMcpRes = await handler(
      new Request(`${BASE_URL}/mcp`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 9,
          method: "tools/call",
          params: { name: "polymarket_markets_trending", arguments: { limit: 5 } }
        })
      })
    );
    assert.equal(pmUnpaidMcpRes.status, 200);
    const pmUnpaidRpc = (await pmUnpaidMcpRes.json()) as { result: { isError: boolean; content: Array<{ text: string }> } };
    assert.equal(pmUnpaidRpc.result.isError, true);
    const pmUnpaidPayload = JSON.parse(pmUnpaidRpc.result.content[0].text) as { status: number; x402Version: number; accepts: Array<{ resource: string; amount: string }> };
    assert.equal(pmUnpaidPayload.status, 402);
    assert.equal(pmUnpaidPayload.x402Version, 2);
    assert.equal(pmUnpaidPayload.accepts[0].resource, `${BASE_URL}/polymarket-intel/v1/markets/trending`);
    assert.equal(pmUnpaidPayload.accepts[0].amount, "10000");

    const pmPaidSearchMcpRes = await handler(
      new Request(`${BASE_URL}/mcp`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 10,
          method: "tools/call",
          params: {
            name: "polymarket_markets_search",
            arguments: { x_payment: createMockPaymentHeader("0x" + "99".repeat(32)), q: "bitcoin" }
          }
        })
      })
    );
    assert.equal(pmPaidSearchMcpRes.status, 200);
    const pmPaidSearchRpc = (await pmPaidSearchMcpRes.json()) as { result: { isError?: boolean; content: Array<{ text: string }> } };
    assert.notEqual(pmPaidSearchRpc.result.isError, true);
    const pmPaidSearchData = JSON.parse(pmPaidSearchRpc.result.content[0].text) as { totalMatched: number; items: Array<{ id: string; liquidityScore: number }> };
    assert.equal(pmPaidSearchData.totalMatched, 2);
    assert.equal(pmPaidSearchData.items[0].id, "pm-btc-150k");
    assert.ok(pmPaidSearchData.items[0].liquidityScore > 50);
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

  it("routes /defi-pulse/* for free health/gas preview, x402 v2 402 challenges, and settled 200 yields & prices", async () => {
    const healthRes = await handler(new Request(`${BASE_URL}/defi-pulse/health`));
    assert.equal(healthRes.status, 200);
    const healthBody = (await healthRes.json()) as { status: string; service: string };
    assert.equal(healthBody.status, "ok");
    assert.equal(healthBody.service, "x402-defi-pulse");

    const gasRes = await handler(new Request(`${BASE_URL}/defi-pulse/v1/gas/preview`));
    assert.equal(gasRes.status, 200);
    const gasBody = (await gasRes.json()) as {
      chains: { ethereum: { gasPriceGwei: number; status: string }; base: { gasPriceGwei: number; status: string } };
      upgrade: { yieldsEndpoint: string; pricesEndpoint: string };
    };
    assert.equal(gasBody.chains.ethereum.status, "ok");
    assert.equal(gasBody.chains.ethereum.gasPriceGwei, 1);
    assert.equal(gasBody.chains.base.status, "ok");
    assert.equal(gasBody.chains.base.gasPriceGwei, 0.005);
    assert.equal(gasBody.upgrade.yieldsEndpoint, `${BASE_URL}/defi-pulse/v1/yields/top`);
    assert.equal(gasBody.upgrade.pricesEndpoint, `${BASE_URL}/defi-pulse/v1/prices`);

    // Empty unpaid probe to /v1/yields/top MUST return standard x402 v2 HTTP 402 with bazaar extension
    const unpaidYieldsRes = await handler(new Request(`${BASE_URL}/defi-pulse/v1/yields/top`));
    assert.equal(unpaidYieldsRes.status, 402);
    assert.ok(unpaidYieldsRes.headers.get("PAYMENT-REQUIRED"));
    const unpaidYieldsBody = (await unpaidYieldsRes.json()) as {
      x402Version: number;
      accepts: Array<{ resource: string; amount: string; maxAmountRequired: string; payTo: string }>;
      extensions?: { bazaar?: unknown };
    };
    assert.equal(unpaidYieldsBody.x402Version, 2);
    assert.equal(unpaidYieldsBody.accepts[0].resource, `${BASE_URL}/defi-pulse/v1/yields/top`);
    assert.equal(unpaidYieldsBody.accepts[0].amount, "10000");
    assert.equal(unpaidYieldsBody.accepts[0].maxAmountRequired, "10000");
    assert.equal(unpaidYieldsBody.accepts[0].payTo, DEFAULT_PAY_TO);
    assert.ok(unpaidYieldsBody.extensions?.bazaar);

    // Empty unpaid probe to /v1/prices MUST return standard x402 v2 HTTP 402 with bazaar extension
    const unpaidPricesRes = await handler(new Request(`${BASE_URL}/defi-pulse/v1/prices`));
    assert.equal(unpaidPricesRes.status, 402);
    assert.ok(unpaidPricesRes.headers.get("PAYMENT-REQUIRED"));
    const unpaidPricesBody = (await unpaidPricesRes.json()) as {
      x402Version: number;
      accepts: Array<{ resource: string; amount: string; maxAmountRequired: string; payTo: string }>;
      extensions?: { bazaar?: unknown };
    };
    assert.equal(unpaidPricesBody.x402Version, 2);
    assert.equal(unpaidPricesBody.accepts[0].resource, `${BASE_URL}/defi-pulse/v1/prices`);
    assert.equal(unpaidPricesBody.accepts[0].amount, "10000");
    assert.equal(unpaidPricesBody.accepts[0].maxAmountRequired, "10000");
    assert.equal(unpaidPricesBody.accepts[0].payTo, DEFAULT_PAY_TO);
    assert.ok(unpaidPricesBody.extensions?.bazaar);

    // Paid /v1/yields/top with filtering + APY descending sort
    const paidYieldsRes = await handler(
      new Request(`${BASE_URL}/defi-pulse/v1/yields/top?chain=Base&stablecoinOnly=true&minTvlUsd=500000&limit=5`, {
        headers: { "X-PAYMENT": createMockPaymentHeader("0x" + "66".repeat(32)) }
      })
    );
    assert.equal(paidYieldsRes.status, 200);
    assert.ok(paidYieldsRes.headers.get("X-PAYMENT-RESPONSE"));
    const paidYieldsBody = (await paidYieldsRes.json()) as {
      cached: boolean;
      totalMatched: number;
      items: Array<{ pool: string; apy: number; stablecoin: boolean; chain: string; tvlUsd: number }>;
      paymentReceipt: { settled: boolean };
    };
    assert.equal(paidYieldsBody.paymentReceipt.settled, true);
    assert.equal(paidYieldsBody.totalMatched, 2);
    assert.equal(paidYieldsBody.items[0].pool, "morpho-base-usdc");
    assert.equal(paidYieldsBody.items[1].pool, "aave-base-usdc");
    assert.ok(paidYieldsBody.items[0].apy > paidYieldsBody.items[1].apy);

    // Second paid /v1/yields/top hits TTL cache
    const cachedYieldsRes = await handler(
      new Request(`${BASE_URL}/defi-pulse/v1/yields/top?limit=2`, {
        headers: { "X-PAYMENT": createMockPaymentHeader("0x" + "77".repeat(32)) }
      })
    );
    assert.equal(cachedYieldsRes.status, 200);
    const cachedYieldsBody = (await cachedYieldsRes.json()) as { cached: boolean; items: unknown[] };
    assert.equal(cachedYieldsBody.cached, true);
    assert.equal(cachedYieldsBody.items.length, 2);

    // Paid /v1/prices with shortcut aliases + chain:0x... address
    const paidPricesRes = await handler(
      new Request(`${BASE_URL}/defi-pulse/v1/prices?coins=ETH,BTC,USDC,SOL,XLM,OKB,base:0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913`, {
        headers: { "X-PAYMENT": createMockPaymentHeader("0x" + "88".repeat(32)) }
      })
    );
    assert.equal(paidPricesRes.status, 200);
    assert.ok(paidPricesRes.headers.get("X-PAYMENT-RESPONSE"));
    const paidPricesBody = (await paidPricesRes.json()) as {
      foundCount: number;
      pricesByInput: Record<string, { priceUsd: number; coinKey: string }>;
      paymentReceipt: { settled: boolean };
    };
    assert.equal(paidPricesBody.paymentReceipt.settled, true);
    assert.equal(paidPricesBody.foundCount, 7);
    assert.equal(paidPricesBody.pricesByInput.ETH.priceUsd, 3450.5);
    assert.equal(paidPricesBody.pricesByInput.XLM.coinKey, "coingecko:stellar");
    assert.equal(paidPricesBody.pricesByInput["base:0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"].priceUsd, 0.9999);
  });

  it("routes /polymarket-intel/* for free preview, x402 v2 402 challenges, and settled 200 trending & search", async () => {
    const healthRes = await handler(new Request(`${BASE_URL}/polymarket-intel/health`));
    assert.equal(healthRes.status, 200);
    const healthBody = (await healthRes.json()) as { status: string; service: string };
    assert.equal(healthBody.status, "ok");
    assert.equal(healthBody.service, "x402-polymarket-intel");

    // Free preview returns top 3 active markets sorted by 24h volume with parsed probabilities
    const previewRes = await handler(new Request(`${BASE_URL}/polymarket-intel/v1/markets/preview`));
    assert.equal(previewRes.status, 200);
    const previewBody = (await previewRes.json()) as {
      items: Array<{ id: string; volume24h: number; outcomes: Array<{ outcome: string; probability: number; probabilityPct: number }> }>;
      upgrade: { trendingEndpoint: string; searchEndpoint: string };
    };
    assert.equal(previewBody.items.length, 3);
    assert.equal(previewBody.items[0].id, "pm-btc-150k");
    assert.equal(previewBody.items[0].outcomes[0].outcome, "Yes");
    assert.equal(previewBody.items[0].outcomes[0].probability, 0.64);
    assert.equal(previewBody.items[0].outcomes[0].probabilityPct, 64);
    assert.ok(previewBody.items[0].volume24h >= previewBody.items[1].volume24h);
    assert.equal(previewBody.upgrade.trendingEndpoint, `${BASE_URL}/polymarket-intel/v1/markets/trending`);
    assert.equal(previewBody.upgrade.searchEndpoint, `${BASE_URL}/polymarket-intel/v1/markets/search`);

    // Empty unpaid probe to /v1/markets/trending MUST return standard x402 v2 HTTP 402 with bazaar extension
    const unpaidTrendingRes = await handler(new Request(`${BASE_URL}/polymarket-intel/v1/markets/trending`));
    assert.equal(unpaidTrendingRes.status, 402);
    assert.ok(unpaidTrendingRes.headers.get("PAYMENT-REQUIRED"));
    const unpaidTrendingBody = (await unpaidTrendingRes.json()) as {
      x402Version: number;
      accepts: Array<{ resource: string; amount: string; maxAmountRequired: string; payTo: string }>;
      extensions?: { bazaar?: unknown };
    };
    assert.equal(unpaidTrendingBody.x402Version, 2);
    assert.equal(unpaidTrendingBody.accepts[0].resource, `${BASE_URL}/polymarket-intel/v1/markets/trending`);
    assert.equal(unpaidTrendingBody.accepts[0].amount, "10000");
    assert.equal(unpaidTrendingBody.accepts[0].maxAmountRequired, "10000");
    assert.equal(unpaidTrendingBody.accepts[0].payTo, DEFAULT_PAY_TO);
    assert.ok(unpaidTrendingBody.extensions?.bazaar);

    // Empty unpaid probe to /v1/markets/search MUST return standard x402 v2 HTTP 402 with bazaar extension
    const unpaidSearchRes = await handler(new Request(`${BASE_URL}/polymarket-intel/v1/markets/search`));
    assert.equal(unpaidSearchRes.status, 402);
    assert.ok(unpaidSearchRes.headers.get("PAYMENT-REQUIRED"));
    const unpaidSearchBody = (await unpaidSearchRes.json()) as {
      x402Version: number;
      accepts: Array<{ resource: string; amount: string; maxAmountRequired: string; payTo: string }>;
      extensions?: { bazaar?: unknown };
    };
    assert.equal(unpaidSearchBody.x402Version, 2);
    assert.equal(unpaidSearchBody.accepts[0].resource, `${BASE_URL}/polymarket-intel/v1/markets/search`);
    assert.equal(unpaidSearchBody.accepts[0].amount, "10000");
    assert.equal(unpaidSearchBody.accepts[0].maxAmountRequired, "10000");
    assert.equal(unpaidSearchBody.accepts[0].payTo, DEFAULT_PAY_TO);
    assert.ok(unpaidSearchBody.extensions?.bazaar);

    // Paid /v1/markets/trending with filtering & sortBy=impliedEdge
    const paidTrendingRes = await handler(
      new Request(`${BASE_URL}/polymarket-intel/v1/markets/trending?minLiquidity=100000&minVolume24h=500000&sortBy=impliedEdge&limit=5`, {
        headers: { "X-PAYMENT": createMockPaymentHeader("0x" + "a1".repeat(32)) }
      })
    );
    assert.equal(paidTrendingRes.status, 200);
    assert.ok(paidTrendingRes.headers.get("X-PAYMENT-RESPONSE"));
    const paidTrendingBody = (await paidTrendingRes.json()) as {
      cached: boolean;
      totalMatched: number;
      items: Array<{ id: string; impliedSum: number; arbitrageSignal: { signal: string; hasSpreadSignal: boolean; impliedDeviation: number } }>;
      paymentReceipt: { settled: boolean };
    };
    assert.equal(paidTrendingBody.paymentReceipt.settled, true);
    assert.equal(paidTrendingBody.cached, true);
    assert.equal(paidTrendingBody.totalMatched, 3);
    assert.equal(paidTrendingBody.items[0].id, "pm-fed-cut");
    assert.equal(paidTrendingBody.items[0].impliedSum, 1.04);
    assert.equal(paidTrendingBody.items[0].arbitrageSignal.signal, "overpriced_book");
    assert.equal(paidTrendingBody.items[0].arbitrageSignal.hasSpreadSignal, true);

    // Paid /v1/markets/search with keyword q + minLiquidity
    const paidSearchRes = await handler(
      new Request(`${BASE_URL}/polymarket-intel/v1/markets/search?q=bitcoin&minLiquidity=50000`, {
        headers: { "X-PAYMENT": createMockPaymentHeader("0x" + "a2".repeat(32)) }
      })
    );
    assert.equal(paidSearchRes.status, 200);
    assert.ok(paidSearchRes.headers.get("X-PAYMENT-RESPONSE"));
    const paidSearchBody = (await paidSearchRes.json()) as {
      query: string;
      totalMatched: number;
      items: Array<{ id: string; liquidityScore: number; impliedSum: number }>;
      paymentReceipt: { settled: boolean };
    };
    assert.equal(paidSearchBody.paymentReceipt.settled, true);
    assert.equal(paidSearchBody.query, "bitcoin");
    assert.equal(paidSearchBody.totalMatched, 1);
    assert.equal(paidSearchBody.items[0].id, "pm-btc-150k");
    assert.equal(paidSearchBody.items[0].impliedSum, 1);
    assert.ok(paidSearchBody.items[0].liquidityScore > 50);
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
