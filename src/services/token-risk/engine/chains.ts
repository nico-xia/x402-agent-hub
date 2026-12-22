import { DEFAULT_RPC_URLS, type AppConfig } from "../config.ts";
import type { ChainMetadata, PublicChainInfo, SupportedChainId } from "../types.ts";

export const SUPPORTED_CHAINS: readonly ChainMetadata[] = [
  {
    id: "ethereum",
    name: "Ethereum Mainnet",
    chainId: 1,
    caip2: "eip155:1",
    nativeCurrency: "ETH",
    explorerUrl: "https://etherscan.io",
    defaultRpcUrl: DEFAULT_RPC_URLS.ethereum,
    rpcEnvVar: "RPC_URL_ETHEREUM",
    aliases: ["ethereum", "eth", "mainnet", "1", "eip155:1"]
  },
  {
    id: "base",
    name: "Base Mainnet",
    chainId: 8453,
    caip2: "eip155:8453",
    nativeCurrency: "ETH",
    explorerUrl: "https://basescan.org",
    defaultRpcUrl: DEFAULT_RPC_URLS.base,
    rpcEnvVar: "RPC_URL_BASE",
    aliases: ["base", "base-mainnet", "8453", "eip155:8453"]
  },
  {
    id: "arbitrum",
    name: "Arbitrum One",
    chainId: 42161,
    caip2: "eip155:42161",
    nativeCurrency: "ETH",
    explorerUrl: "https://arbiscan.io",
    defaultRpcUrl: DEFAULT_RPC_URLS.arbitrum,
    rpcEnvVar: "RPC_URL_ARBITRUM",
    aliases: ["arbitrum", "arb", "arbitrum-one", "42161", "eip155:42161"]
  },
  {
    id: "optimism",
    name: "OP Mainnet",
    chainId: 10,
    caip2: "eip155:10",
    nativeCurrency: "ETH",
    explorerUrl: "https://optimistic.etherscan.io",
    defaultRpcUrl: DEFAULT_RPC_URLS.optimism,
    rpcEnvVar: "RPC_URL_OPTIMISM",
    aliases: ["optimism", "op", "op-mainnet", "10", "eip155:10"]
  },
  {
    id: "xlayer",
    name: "X Layer Mainnet",
    chainId: 196,
    caip2: "eip155:196",
    nativeCurrency: "OKB",
    explorerUrl: "https://www.oklink.com/xlayer",
    defaultRpcUrl: DEFAULT_RPC_URLS.xlayer,
    rpcEnvVar: "RPC_URL_XLAYER",
    aliases: ["xlayer", "x-layer", "okx-xlayer", "196", "eip155:196"]
  }
];

const CHAIN_ALIAS_MAP = new Map<string, ChainMetadata>();
for (const chain of SUPPORTED_CHAINS) {
  for (const alias of chain.aliases) {
    CHAIN_ALIAS_MAP.set(alias.toLowerCase(), chain);
  }
}

export function resolveChainMetadata(input: string): ChainMetadata | null {
  const normalized = input.trim().toLowerCase();
  if (!normalized) return null;
  return CHAIN_ALIAS_MAP.get(normalized) ?? null;
}

export function getChainMetadata(id: SupportedChainId): ChainMetadata {
  const found = SUPPORTED_CHAINS.find((c) => c.id === id);
  if (!found) {
    throw new Error(`Unsupported chain: ${id}`);
  }
  return found;
}

export function listSupportedChains(config: AppConfig): PublicChainInfo[] {
  return SUPPORTED_CHAINS.map((c) => ({
    id: c.id,
    name: c.name,
    chainId: c.chainId,
    caip2: c.caip2,
    nativeCurrency: c.nativeCurrency,
    explorerUrl: c.explorerUrl,
    rpcConfigured: Boolean(config.rpcUrls[c.id])
  }));
}
