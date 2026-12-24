import { loadConfig as loadBountyConfig, type AppConfig as BountyAppConfig } from "./services/bounty-radar/config.ts";
import { loadConfig as loadDefiPulseConfig, type AppConfig as DefiPulseAppConfig } from "./services/defi-pulse/config.ts";
import { loadConfig as loadPolymarketIntelConfig, type AppConfig as PolymarketIntelAppConfig } from "./services/polymarket-intel/config.ts";
import { loadConfig as loadSentinelConfig, type AppConfig as SentinelAppConfig } from "./services/solidity-sentinel/config.ts";
import { loadConfig as loadRiskConfig, type AppConfig as RiskAppConfig } from "./services/token-risk/config.ts";

export const HUB_SERVICE_NAME = "x402-agent-hub";
export const HUB_SERVICE_VERSION = "1.2.0";
export const DEFAULT_PAY_TO = "0x681fe2a52ecee7291c06fc95ee4a0a6dbf625cbc";
export const DEFAULT_NETWORK = "eip155:8453";
export const DEFAULT_ASSET_BASE_USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
export const CDP_MAINNET_FACILITATOR_URL = "https://api.cdp.coinbase.com/platform/v2/x402";

export interface HubConfig {
  host: string;
  port: number;
  publicBaseUrl: string;
  payTo: string;
  network: string;
  networkAlias: string;
  chainId: number;
  asset: string;
  assetSymbol: string;
  assetDecimals: number;
  facilitatorUrl: string;
  facilitatorAuthHeader?: string;
  cdpApiKeyId?: string;
  cdpApiKeySecret?: string;
  iconUrl?: string;
  autoSettle: boolean;
  bountyRadar: BountyAppConfig;
  soliditySentinel: SentinelAppConfig;
  tokenRisk: RiskAppConfig;
  defiPulse: DefiPulseAppConfig;
  polymarketIntel: PolymarketIntelAppConfig;
}

function getDefaultEnv(): Record<string, string | undefined> {
  const proc = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process;
  return proc?.env ?? {};
}

export function loadHubConfig(env: Record<string, string | undefined> = getDefaultEnv()): HubConfig {
  const unifiedEnv: Record<string, string | undefined> = {
    ...env,
    PORT: env.PORT ?? "8787",
    PAY_TO_ADDRESS: env.PAY_TO_ADDRESS?.trim() || env.X402_PAY_TO?.trim() || DEFAULT_PAY_TO
  };

  const bountyRadar = loadBountyConfig(unifiedEnv);
  const soliditySentinel = loadSentinelConfig(unifiedEnv);
  const tokenRisk = loadRiskConfig(unifiedEnv);
  const defiPulse = loadDefiPulseConfig(unifiedEnv);
  const polymarketIntel = loadPolymarketIntelConfig(unifiedEnv);

  return {
    host: bountyRadar.host,
    port: bountyRadar.port,
    publicBaseUrl: bountyRadar.publicBaseUrl,
    payTo: bountyRadar.payTo,
    network: bountyRadar.network,
    networkAlias: bountyRadar.networkAlias,
    chainId: bountyRadar.chainId,
    asset: bountyRadar.asset,
    assetSymbol: bountyRadar.assetSymbol,
    assetDecimals: bountyRadar.assetDecimals,
    facilitatorUrl: bountyRadar.facilitatorUrl,
    facilitatorAuthHeader: bountyRadar.facilitatorAuthHeader,
    cdpApiKeyId: bountyRadar.cdpApiKeyId,
    cdpApiKeySecret: bountyRadar.cdpApiKeySecret,
    iconUrl: bountyRadar.iconUrl,
    autoSettle: bountyRadar.autoSettle,
    bountyRadar,
    soliditySentinel,
    tokenRisk,
    defiPulse,
    polymarketIntel
  };
}

export function formatUsdcFromAtomic(atomic: string): string {
  const num = BigInt(atomic);
  const whole = num / 1_000_000n;
  const frac = (num % 1_000_000n).toString().padStart(6, "0").replace(/0+$/, "");
  if (!frac) return `${whole}.00`;
  return frac.length === 1 ? `${whole}.${frac}0` : `${whole}.${frac}`;
}
