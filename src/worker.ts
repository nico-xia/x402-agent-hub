import { handleHubFetchRequest, type FetchHandlerEnv } from "./hub-handler.ts";

export interface WorkerEnv extends FetchHandlerEnv {
  PUBLIC_BASE_URL?: string;
  PAY_TO_ADDRESS?: string;
  X402_PAY_TO?: string;
  X402_NETWORK?: string;
  X402_ASSET?: string;
  X402_FACILITATOR_URL?: string;
  X402_FACILITATOR_AUTH_HEADER?: string;
  CDP_API_KEY_ID?: string;
  CDP_API_KEY_SECRET?: string;
  X402_ICON_URL?: string;
  X402_AUTO_SETTLE?: string;
  PRICE_VERIFIED_USDC_ATOMIC?: string;
  PRICE_SEARCH_USDC_ATOMIC?: string;
  PRICE_SCAN_FULL_USDC_ATOMIC?: string;
  PRICE_RISK_FULL_USDC_ATOMIC?: string;
  GITHUB_TOKEN?: string;
  CACHE_TTL_MS?: string;
  UPSTREAM_TIMEOUT_MS?: string;
  RPC_ETHEREUM_URL?: string;
  RPC_BASE_URL?: string;
  RPC_ARBITRUM_URL?: string;
  RPC_OPTIMISM_URL?: string;
  RPC_XLAYER_URL?: string;
}

export { handleHubFetchRequest };

export default {
  async fetch(request: Request, env: WorkerEnv = {}): Promise<Response> {
    return handleHubFetchRequest(request, env);
  }
};
