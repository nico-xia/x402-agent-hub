import type { AppConfig } from "../config.ts";
import type {
  BytecodeAnalysis,
  FetchLike,
  FullTokenRiskReport,
  PreviewTokenRiskReport,
  ProxyInfo,
  RiskFinding,
  RiskLevel,
  RiskRequestInput,
  RiskSeverity,
  RiskSummary,
  TokenMetadata
} from "../types.ts";
import { analyzeContractBytecode } from "./bytecode.ts";
import { getChainMetadata, resolveChainMetadata } from "./chains.ts";
import { fetchOnChainContractSnapshot } from "./rpc.ts";

const EVM_ADDRESS_RE = /^0x[a-fA-F0-9]{40}$/;

const SEVERITY_RANK: Record<RiskSeverity, number> = {
  critical: 5,
  high: 4,
  medium: 3,
  low: 2,
  info: 1
};

export function validateRiskInput(
  body: unknown
): { ok: true; value: RiskRequestInput } | { ok: false; error: string } {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, error: "Request body must be a JSON object with chain and address" };
  }
  const candidate = body as Record<string, unknown>;
  if (typeof candidate.chain !== "string" || !candidate.chain.trim()) {
    return { ok: false, error: "Field 'chain' is required (ethereum, base, arbitrum, optimism, xlayer)" };
  }
  const chainMeta = resolveChainMetadata(candidate.chain);
  if (!chainMeta) {
    return {
      ok: false,
      error: `Unsupported chain "${candidate.chain}". Supported chains: ethereum, base, arbitrum, optimism, xlayer`
    };
  }
  if (typeof candidate.address !== "string" || !EVM_ADDRESS_RE.test(candidate.address.trim())) {
    return { ok: false, error: "Field 'address' must be a valid 0x-prefixed 20-byte EVM address" };
  }

  return {
    ok: true,
    value: {
      chain: chainMeta.id,
      address: candidate.address.trim().toLowerCase()
    }
  };
}

function classifyRiskLevel(riskScore: number): RiskLevel {
  if (riskScore >= 75) return "critical";
  if (riskScore >= 50) return "high";
  if (riskScore >= 25) return "medium";
  return "low";
}

function summarizeFindings(findings: RiskFinding[]): RiskSummary {
  const summary: RiskSummary = { critical: 0, high: 0, medium: 0, low: 0, info: 0, total: findings.length };
  for (const f of findings) {
    summary[f.severity]++;
  }
  return summary;
}

export function scoreTokenRisk(
  isContract: boolean,
  token: TokenMetadata,
  proxy: ProxyInfo,
  bytecode: BytecodeAnalysis
): {
  riskScore: number;
  safetyScore: number;
  riskLevel: RiskLevel;
  actionableLabels: string[];
  findings: RiskFinding[];
  recommendations: string[];
} {
  if (!isContract) {
    const findings: RiskFinding[] = [
      {
        id: "RISK-EOA",
        label: "EOA_NOT_CONTRACT",
        title: "Address Has No Deployed Contract Bytecode (EOA)",
        severity: "info",
        scoreImpact: 0,
        evidence: "eth_getCode returned 0x (0 bytes).",
        recommendation: "Verify the chain and contract address; this address is an externally owned account or undeployed contract."
      }
    ];
    return {
      riskScore: 0,
      safetyScore: 100,
      riskLevel: "low",
      actionableLabels: ["EOA_NOT_CONTRACT"],
      findings,
      recommendations: ["Confirm the target network and address before interacting."]
    };
  }

  const findings: RiskFinding[] = [];
  const labels = new Set<string>();
  const recommendations = new Set<string>();
  let score = 0;

  // 1. SELFDESTRUCT opcode (0xff)
  if (bytecode.hasSelfdestruct) {
    const sigs = bytecode.opcodeSignals.filter((s) => s.mnemonic === "SELFDESTRUCT");
    const totalCount = sigs.reduce((acc, s) => acc + s.count, 0);
    score += 35;
    labels.add("HAS_SELFDESTRUCT");
    findings.push({
      id: "RISK-001",
      label: "HAS_SELFDESTRUCT",
      title: "SELFDESTRUCT Opcode (0xff) Present in Bytecode",
      severity: "critical",
      scoreImpact: 35,
      evidence: `Detected ${totalCount} SELFDESTRUCT (0xff) instruction(s) across ${sigs.map((s) => s.source).join(", ")} bytecode.`,
      recommendation: "Treat with extreme caution: contract logic or implementation may be destructible or sweepable."
    });
    recommendations.add("Do not grant unlimited approvals or hold large balances in contracts containing SELFDESTRUCT.");
  }

  // 2. Proxy / Upgradeability (EIP-1967 / EIP-1167 / upgradeTo selectors)
  const upgradeSelectors = bytecode.selectorsDetected.filter((s) => s.category === "upgrade");
  if (proxy.isProxy || upgradeSelectors.length > 0) {
    const impact = 20;
    score += impact;
    if (proxy.isProxy) {
      labels.add("UPGRADEABLE_PROXY");
    }
    if (upgradeSelectors.length > 0) {
      labels.add("HAS_UPGRADE_TO");
    }
    const evidenceParts: string[] = [];
    if (proxy.isProxy) {
      evidenceParts.push(
        `${proxy.standard} proxy detected (implementation=${proxy.implementation ?? "none"}, admin=${proxy.admin ?? "none"})`
      );
    }
    if (upgradeSelectors.length > 0) {
      evidenceParts.push(
        `Upgrade selectors detected: ${upgradeSelectors.map((s) => `${s.signature} [${s.selector}]`).join(", ")}`
      );
    }
    findings.push({
      id: "RISK-002",
      label: proxy.isProxy ? "UPGRADEABLE_PROXY" : "HAS_UPGRADE_TO",
      title: "Upgradeable Proxy / Mutable Implementation Logic",
      severity: "high",
      scoreImpact: impact,
      evidence: evidenceParts.join("; "),
      recommendation: "Verify whether the proxy admin or upgrade authority is controlled by a timelocked multisig rather than a single EOA."
    });
    recommendations.add("Audit the proxy admin address and confirm timelock + multisig governance before trusting long-term custody.");
  }

  // 3. DELEGATECALL opcode (0xf4)
  if (bytecode.hasDelegatecall) {
    const sigs = bytecode.opcodeSignals.filter((s) => s.mnemonic === "DELEGATECALL");
    const totalCount = sigs.reduce((acc, s) => acc + s.count, 0);
    // Lower incremental penalty if already accounted for as a standard EIP-1967/1167 proxy
    const impact = proxy.isProxy ? 5 : 15;
    score += impact;
    labels.add("HAS_DELEGATECALL");
    findings.push({
      id: "RISK-003",
      label: "HAS_DELEGATECALL",
      title: "DELEGATECALL Opcode (0xf4) Present in Bytecode",
      severity: proxy.isProxy ? "medium" : "high",
      scoreImpact: impact,
      evidence: `Detected ${totalCount} DELEGATECALL (0xf4) instruction(s) in ${sigs.map((s) => s.source).join(", ")} bytecode.`,
      recommendation: "Inspect delegatecall target restrictions to ensure arbitrary external contracts cannot overwrite storage."
    });
    recommendations.add("Verify that DELEGATECALL targets are immutable or strictly gated by governance.");
  }

  // 4. Minting selectors
  const mintSelectors = bytecode.selectorsDetected.filter((s) => s.category === "mint");
  if (mintSelectors.length > 0) {
    score += 20;
    labels.add("MINTABLE_SUPPLY");
    findings.push({
      id: "RISK-004",
      label: "MINTABLE_SUPPLY",
      title: "Privileged Token Minting Function Detected",
      severity: "high",
      scoreImpact: 20,
      evidence: `Detected mint selector(s): ${mintSelectors.map((s) => `${s.signature} [${s.selector}]`).join(", ")}`,
      recommendation: "Check whether minting is capped, role-restricted, or controlled by a single privileged owner."
    });
    recommendations.add("Verify supply cap and minter role governance before sizing liquidity or collateral exposure.");
  }

  // 5. Blacklist / Freeze selectors
  const censorSelectors = bytecode.selectorsDetected.filter((s) => s.category === "blacklist" || s.category === "freeze");
  if (censorSelectors.length > 0) {
    score += 15;
    labels.add("BLACKLIST_OR_FREEZE");
    findings.push({
      id: "RISK-005",
      label: "BLACKLIST_OR_FREEZE",
      title: "Address Blacklist or Balance Freeze Capability Detected",
      severity: "high",
      scoreImpact: 15,
      evidence: `Detected restriction selector(s): ${censorSelectors.map((s) => `${s.signature} [${s.selector}]`).join(", ")}`,
      recommendation: "Account for censorship/freeze risk; malicious or centralized operators can block selling or transfers."
    });
    recommendations.add("Simulate sell/transfer paths and confirm blacklist authority is a known regulated issuer or disabled.");
  }

  // 6. Mutable Fee / Tax selectors
  const feeSelectors = bytecode.selectorsDetected.filter((s) => s.category === "fee");
  if (feeSelectors.length > 0) {
    score += 15;
    labels.add("MUTABLE_FEE");
    findings.push({
      id: "RISK-006",
      label: "MUTABLE_FEE",
      title: "Dynamic Transfer Fee / Tax Setter Detected",
      severity: "high",
      scoreImpact: 15,
      evidence: `Detected fee-mutation selector(s): ${feeSelectors.map((s) => `${s.signature} [${s.selector}]`).join(", ")}`,
      recommendation: "Check for hard-coded maximum fee caps; uncapped setFee functions enable 100% honeypot tax rugs."
    });
    recommendations.add("Verify on-chain fee bounds and monitor setFee transactions before trading.");
  }

  // 7. Pausable selectors
  const pauseSelectors = bytecode.selectorsDetected.filter((s) => s.category === "pause");
  if (pauseSelectors.length > 0) {
    score += 10;
    labels.add("PAUSABLE_TRANSFERS");
    findings.push({
      id: "RISK-007",
      label: "PAUSABLE_TRANSFERS",
      title: "Contract Pause / Transfer Halt Control Detected",
      severity: "medium",
      scoreImpact: 10,
      evidence: `Detected pause selector(s): ${pauseSelectors.map((s) => `${s.signature} [${s.selector}]`).join(", ")}`,
      recommendation: "Confirm who holds the pauser role and whether emergency pauses can lock user exits."
    });
  }

  // 8. Owner / Ownership renounced status
  const hasPrivilegedSurface = findings.length > 0;
  if (token.owner) {
    const impact = hasPrivilegedSurface ? 10 : 5;
    score += impact;
    labels.add("PRIVILEGED_OWNER_ACTIVE");
    findings.push({
      id: "RISK-008",
      label: "PRIVILEGED_OWNER_ACTIVE",
      title: "Active Contract Owner Detected via owner()",
      severity: hasPrivilegedSurface ? "medium" : "low",
      scoreImpact: impact,
      evidence: `owner() returned active address ${token.owner}.`,
      recommendation: "Verify whether the owner address is a hardware multisig/timelock rather than a hot EOA."
    });
  } else if (token.ownershipRenounced === true) {
    score = Math.max(0, score - 5);
    labels.add("OWNERSHIP_RENOUNCED");
    findings.push({
      id: "RISK-009",
      label: "OWNERSHIP_RENOUNCED",
      title: "Ownership Renounced (Zero Address Owner)",
      severity: "info",
      scoreImpact: -5,
      evidence: "owner() returned 0x0000000000000000000000000000000000000000.",
      recommendation: "Still confirm no separate AccessControl roles or proxy admin keys remain active."
    });
  }

  if (findings.length === 0) {
    labels.add("NO_PRIVILEGED_BYTECODE_SIGNALS");
    recommendations.add("No high-risk privileged selectors or destructive opcodes detected in bytecode; still verify source code and liquidity locks.");
  }

  const clampedRiskScore = Math.max(0, Math.min(100, Math.round(score)));
  const safetyScore = 100 - clampedRiskScore;

  findings.sort((a, b) => {
    const sevDiff = SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity];
    if (sevDiff !== 0) return sevDiff;
    return b.scoreImpact - a.scoreImpact;
  });

  return {
    riskScore: clampedRiskScore,
    safetyScore,
    riskLevel: classifyRiskLevel(clampedRiskScore),
    actionableLabels: Array.from(labels),
    findings,
    recommendations: Array.from(recommendations)
  };
}

export interface AnalyzeRiskOptions {
  fetchFn?: FetchLike;
}

export async function analyzeTokenRiskFull(
  input: RiskRequestInput,
  config: AppConfig,
  options: AnalyzeRiskOptions = {}
): Promise<FullTokenRiskReport> {
  const chainMeta = getChainMetadata(input.chain);
  const rpcUrl = config.rpcUrls[input.chain];

  const snapshot = await fetchOnChainContractSnapshot(rpcUrl, input.address, {
    fetchFn: options.fetchFn,
    timeoutMs: config.upstreamTimeoutMs
  });

  const bytecode = analyzeContractBytecode(snapshot.bytecode, snapshot.implementationBytecode);
  const isContract = bytecode.bytecodeSizeBytes > 0;
  const scored = scoreTokenRisk(isContract, snapshot.token, snapshot.proxy, bytecode);

  return {
    chain: chainMeta.id,
    chainId: chainMeta.chainId,
    caip2: chainMeta.caip2,
    address: input.address.toLowerCase(),
    isContract,
    riskScore: scored.riskScore,
    safetyScore: scored.safetyScore,
    riskLevel: scored.riskLevel,
    actionableLabels: scored.actionableLabels,
    token: snapshot.token,
    proxy: snapshot.proxy,
    bytecode,
    summary: summarizeFindings(scored.findings),
    findings: scored.findings,
    recommendations: scored.recommendations,
    analyzedAt: new Date().toISOString()
  };
}

export async function analyzeTokenRiskPreview(
  input: RiskRequestInput,
  config: AppConfig,
  options: AnalyzeRiskOptions = {}
): Promise<PreviewTokenRiskReport> {
  const full = await analyzeTokenRiskFull(input, config, options);
  const top = full.findings[0] ?? null;

  return {
    chain: full.chain,
    chainId: full.chainId,
    caip2: full.caip2,
    address: full.address,
    isContract: full.isContract,
    isProxy: full.proxy.isProxy,
    token: {
      name: full.token.name,
      symbol: full.token.symbol,
      decimals: full.token.decimals
    },
    riskScore: full.riskScore,
    safetyScore: full.safetyScore,
    riskLevel: full.riskLevel,
    summary: full.summary,
    sampleFinding: top
      ? {
          id: top.id,
          label: top.label,
          title: top.title,
          severity: top.severity,
          redacted: true
        }
      : null,
    redactedFindingsCount: Math.max(0, full.findings.length - (top ? 1 : 0)),
    analyzedAt: full.analyzedAt
  };
}
