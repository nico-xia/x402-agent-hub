# x402-agent-hub

Zero-dependency, single-deployment **x402 Base USDC** commercial API & Streamable HTTP **MCP** edge gateway aggregating 3 production Web3 intelligence products into one unified endpoint.

- **Zero third-party runtime dependencies** — pure Web Standard Fetch API + TypeScript.
- **One-click free deployment** — Cloudflare Workers (`wrangler.toml`), Vercel (`vercel.json`), Docker (`Dockerfile`), or native Node.js 24 (`node src/index.ts`).
- **Unified Base Mainnet USDC Settlement** — `eip155:8453` (`0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913`) paying directly to `0x681fe2a52ecee7291c06fc95ee4a0a6dbf625cbc`.
- **4 x402 Paid Endpoints** with full `extensions.bazaar` metadata + **12 Unified MCP Tools** over `POST /mcp`.

## Mounted Services & Pricing

| Service | Prefix | Free Endpoints | Paid Endpoints (Base USDC via x402) |
| :--- | :--- | :--- | :--- |
| **Web3 Bounty Radar** | `/bounty-radar/*` | `GET /bounty-radar/health`<br>`GET /bounty-radar/v1/bounties/preview` | `GET /bounty-radar/v1/bounties/verified` (**$0.05**)<br>`GET /bounty-radar/v1/bounties/search` (**$0.02**) |
| **x402 Solidity Sentinel** | `/solidity-sentinel/*` | `GET /solidity-sentinel/health`<br>`GET /solidity-sentinel/v1/rules`<br>`POST /solidity-sentinel/v1/scan/preview` | `POST /solidity-sentinel/v1/scan/full` (**$0.10**) |
| **x402 Token Risk API** | `/token-risk/*` | `GET /token-risk/health`<br>`GET /token-risk/v1/chains`<br>`POST /token-risk/v1/risk/preview` | `POST /token-risk/v1/risk/full` (**$0.03**) |

## Unified Hub Endpoints

- `GET /` — Hub metadata, 3-service catalog, and Base USDC payment settings.
- `GET /health` — Aggregated health check & cache status.
- `GET /.well-known/x402` — Unified x402 v1 discovery document for all 4 paid endpoints & `extensions.bazaar` schemas.
- `GET /openapi.json` — Complete merged OpenAPI 3.1.0 specification.
- `GET /.well-known/mcp/server-card.json` — Unified MCP Server Card listing all 12 tools.
- `POST /mcp` — Unified Streamable HTTP MCP JSON-RPC 2.0 endpoint exposing all 12 tools:
  - Bounty Radar: `bounty_radar_preview`, `bounty_radar_x402_info`, `bounty_radar_verified`, `bounty_radar_search`
  - Solidity Sentinel: `solidity_scan_preview`, `solidity_scan_full`, `solidity_sentinel_rules`, `solidity_sentinel_x402_info`
  - Token Risk: `token_risk_preview`, `token_risk_full`, `token_risk_chains`, `token_risk_x402_info`

## Quick Start

### Local (Node.js 24+)

```bash
git clone https://github.com/nico-xia/x402-agent-hub.git
cd x402-agent-hub
npm test
npm start
```

### Cloudflare Workers (Free Tier)

```bash
npx wrangler deploy
```

### Vercel (Free Tier)

```bash
npx vercel --prod
```

### Docker

```bash
docker build -t x402-agent-hub .
docker run -p 8787:8787 x402-agent-hub
```

## License

MIT
