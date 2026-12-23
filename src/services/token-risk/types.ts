export type SupportedChainId = "ethereum" | "base" | "arbitrum" | "optimism" | "xlayer";
export type RiskLevel = "low" | "medium" | "high" | "critical";
export type RiskSeverity = "critical" | "high" | "medium" | "low" | "info";

export interface ChainMetadata {
  id: SupportedChainId;
  name: string;
  chainId: number;
  caip2: string;
  nativeCurrency: string;
  explorerUrl: string;
  defaultRpcUrl: string;
  rpcEnvVar: string;
  aliases: string[];
}

export interface PublicChainInfo {
  id: SupportedChainId;
  name: string;
  chainId: number;
  caip2: string;
  nativeCurrency: string;
  explorerUrl: string;
  rpcConfigured: boolean;
}

export interface RiskRequestInput {
  chain: SupportedChainId;
  address: string;
}

export interface TokenMetadata {
  name: string | null;
  symbol: string | null;
  decimals: number | null;
  totalSupplyRaw: string | null;
  totalSupplyFormatted: string | null;
  owner: string | null;
  ownershipRenounced: boolean | null;
}

export interface ProxyInfo {
  isProxy: boolean;
  standard: "EIP-1967" | "EIP-1167" | null;
  implementation: string | null;
  admin: string | null;
  beacon: string | null;
}

export interface SelectorMatch {
  selector: string;
  signature: string;
  category: string;
  label: string;
  severity: RiskSeverity;
  source: "contract" | "implementation";
  description: string;
}

export interface OpcodeSignal {
  opcode: string;
  mnemonic: string;
  count: number;
  severity: RiskSeverity;
  source: "contract" | "implementation";
  description: string;
}

export interface BytecodeAnalysis {
  bytecodeSizeBytes: number;
  implementationBytecodeSizeBytes: number | null;
  hasMetadataSuffix: boolean;
  selectorsDetected: SelectorMatch[];
  opcodeSignals: OpcodeSignal[];
  hasSelfdestruct: boolean;
  hasDelegatecall: boolean;
}

export interface RiskFinding {
  id: string;
  label: string;
  title: string;
  severity: RiskSeverity;
  scoreImpact: number;
  evidence: string;
  recommendation: string;
}

export interface RiskSummary {
  critical: number;
  high: number;
  medium: number;
  low: number;
  info: number;
  total: number;
}

export interface FullTokenRiskReport {
  chain: SupportedChainId;
  chainId: number;
  caip2: string;
  address: string;
  isContract: boolean;
  riskScore: number;
  safetyScore: number;
  riskLevel: RiskLevel;
  actionableLabels: string[];
  token: TokenMetadata;
  proxy: ProxyInfo;
  bytecode: BytecodeAnalysis;
  summary: RiskSummary;
  findings: RiskFinding[];
  recommendations: string[];
  analyzedAt: string;
}

export interface PreviewSampleFinding {
  id: string;
  label: string;
  title: string;
  severity: RiskSeverity;
  redacted: true;
}

export interface PreviewTokenRiskReport {
  chain: SupportedChainId;
  chainId: number;
  caip2: string;
  address: string;
  isContract: boolean;
  isProxy: boolean;
  token: {
    name: string | null;
    symbol: string | null;
    decimals: number | null;
  };
  riskScore: number;
  safetyScore: number;
  riskLevel: RiskLevel;
  summary: RiskSummary;
  sampleFinding: PreviewSampleFinding | null;
  redactedFindingsCount: number;
  analyzedAt: string;
}

export interface X402BazaarExtension {
  info: {
    input: {
      type: "http";
      method: "POST";
      bodyType: "json";
      body: Record<string, unknown>;
    };
    output: {
      type: "json";
      example: Record<string, unknown>;
    };
  };
  schema: Record<string, unknown>;
}

export interface X402Extensions {
  bazaar: X402BazaarExtension;
}

export interface X402PaymentRequirements {
  scheme: "exact";
  network: string;
  amount: string;
  maxAmountRequired: string;
  resource: string;
  description: string;
  mimeType: string;
  payTo: string;
  maxTimeoutSeconds: number;
  asset: string;
  extra: {
    name: string;
    version: string;
    chainId: number;
    networkAlias: string;
    assetSymbol: string;
    assetDecimals: number;
  };
}

export interface X402PaymentPayload {
  x402Version: number;
  scheme: string;
  network: string;
  payload: Record<string, unknown>;
}

export interface X402VerificationResult {
  ok: boolean;
  statusCode: number;
  error?: string;
  payer?: string;
  txHash?: string;
  network?: string;
  settled?: boolean;
}

export interface X402DiscoveryDocument {
  x402Version: number;
  service: {
    name: string;
    version: string;
    description: string;
    iconUrl?: string;
    openapiUrl: string;
    mcpEndpoint: string;
    mcpServerCardUrl: string;
  };
  payment: {
    scheme: "exact";
    payTo: string;
    network: string;
    networkAlias: string;
    chainId: number;
    asset: string;
    assetSymbol: string;
    assetDecimals: number;
    facilitatorUrl: string;
  };
  resources: {
    path: string;
    method: "POST";
    priceAtomic: string;
    priceUsdc: string;
    description: string;
    accepts: X402PaymentRequirements[];
    extensions: X402Extensions;
  }[];
}

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
