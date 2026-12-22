import type { BytecodeAnalysis, OpcodeSignal, RiskSeverity, SelectorMatch } from "../types.ts";

export interface SelectorRule {
  selector: string; // 8 lowercase hex chars without 0x
  signature: string;
  category: "mint" | "pause" | "blacklist" | "freeze" | "fee" | "upgrade";
  label: string;
  severity: RiskSeverity;
  description: string;
}

// Verified 4-byte keccak256 function selectors for privileged/high-risk EVM functions
export const HIGH_RISK_SELECTORS: readonly SelectorRule[] = [
  // Minting / Supply Expansion
  {
    selector: "40c10f19",
    signature: "mint(address,uint256)",
    category: "mint",
    label: "MINTABLE_SUPPLY",
    severity: "high",
    description: "Contract exposes mint(address,uint256), allowing privileged actors to expand token supply."
  },
  {
    selector: "a0712d68",
    signature: "mint(uint256)",
    category: "mint",
    label: "MINTABLE_SUPPLY",
    severity: "high",
    description: "Contract exposes mint(uint256), allowing supply inflation if unrestricted or controlled by an EOA."
  },
  {
    selector: "6a627842",
    signature: "mint(address)",
    category: "mint",
    label: "MINTABLE_SUPPLY",
    severity: "high",
    description: "Contract exposes mint(address), permitting token minting."
  },
  {
    selector: "449a52f8",
    signature: "mintTo(address,uint256)",
    category: "mint",
    label: "MINTABLE_SUPPLY",
    severity: "high",
    description: "Contract exposes mintTo(address,uint256), permitting privileged token minting."
  },
  // Pausing / Transfer Halts
  {
    selector: "8456cb59",
    signature: "pause()",
    category: "pause",
    label: "PAUSABLE_TRANSFERS",
    severity: "medium",
    description: "Contract exposes pause(), allowing an operator to halt transfers or core protocol operations."
  },
  {
    selector: "3f4ba83a",
    signature: "unpause()",
    category: "pause",
    label: "PAUSABLE_TRANSFERS",
    severity: "low",
    description: "Contract exposes unpause(), indicating pausable transfer controls."
  },
  // Blacklist / Freeze / Censorship
  {
    selector: "f9f92be4",
    signature: "blacklist(address)",
    category: "blacklist",
    label: "BLACKLIST_OR_FREEZE",
    severity: "high",
    description: "Contract exposes blacklist(address), enabling selective address blocking/censorship."
  },
  {
    selector: "0ecb93c0",
    signature: "addBlackList(address)",
    category: "blacklist",
    label: "BLACKLIST_OR_FREEZE",
    severity: "high",
    description: "Contract exposes addBlackList(address), enabling address blacklisting (USDT-style)."
  },
  {
    selector: "44337ea1",
    signature: "blacklistAddress(address,bool)",
    category: "blacklist",
    label: "BLACKLIST_OR_FREEZE",
    severity: "high",
    description: "Contract exposes blacklistAddress(address,bool), enabling selective transfer blocking."
  },
  {
    selector: "fe575a87",
    signature: "isBlacklisted(address)",
    category: "blacklist",
    label: "BLACKLIST_OR_FREEZE",
    severity: "medium",
    description: "Contract exposes isBlacklisted(address), confirming blacklist enforcement logic."
  },
  {
    selector: "8d1fdf2f",
    signature: "freeze(address)",
    category: "freeze",
    label: "BLACKLIST_OR_FREEZE",
    severity: "high",
    description: "Contract exposes freeze(address), allowing an operator to freeze holder balances."
  },
  {
    selector: "d73dd623",
    signature: "freezeAccount(address,bool)",
    category: "freeze",
    label: "BLACKLIST_OR_FREEZE",
    severity: "high",
    description: "Contract exposes freezeAccount(address,bool), allowing account freezing."
  },
  // Mutable Fees / Tax Manipulation
  {
    selector: "69fe0e2d",
    signature: "setFee(uint256)",
    category: "fee",
    label: "MUTABLE_FEE",
    severity: "high",
    description: "Contract exposes setFee(uint256), allowing fee or tax rates to be modified post-deployment."
  },
  {
    selector: "0b78f9c0",
    signature: "setFees(uint256,uint256)",
    category: "fee",
    label: "MUTABLE_FEE",
    severity: "high",
    description: "Contract exposes setFees(uint256,uint256), allowing buy/sell fees to be altered."
  },
  {
    selector: "061c82d0",
    signature: "setTaxFeePercent(uint256)",
    category: "fee",
    label: "MUTABLE_FEE",
    severity: "high",
    description: "Contract exposes setTaxFeePercent(uint256), allowing dynamic tax rate changes."
  },
  // Upgradeability
  {
    selector: "3659cfe6",
    signature: "upgradeTo(address)",
    category: "upgrade",
    label: "UPGRADEABLE_LOGIC",
    severity: "high",
    description: "Contract exposes upgradeTo(address), enabling replacement of contract implementation logic."
  },
  {
    selector: "4f1ef286",
    signature: "upgradeToAndCall(address,bytes)",
    category: "upgrade",
    label: "UPGRADEABLE_LOGIC",
    severity: "high",
    description: "Contract exposes upgradeToAndCall(address,bytes), enabling implementation upgrade with delegatecall."
  }
];

const SELECTOR_MAP = new Map<string, SelectorRule>(
  HIGH_RISK_SELECTORS.map((rule) => [rule.selector, rule])
);

function hexToBytes(bytecodeHex: string): Uint8Array {
  const clean = bytecodeHex.startsWith("0x") || bytecodeHex.startsWith("0X") ? bytecodeHex.slice(2) : bytecodeHex;
  if (clean.length === 0 || clean.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(clean)) {
    return new Uint8Array(0);
  }
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function bytesToHex(bytes: Uint8Array, start: number, len: number): string {
  let out = "";
  for (let i = start; i < start + len && i < bytes.length; i++) {
    out += bytes[i]!.toString(16).padStart(2, "0");
  }
  return out;
}

function stripCborMetadata(bytes: Uint8Array): { code: Uint8Array; stripped: boolean } {
  if (bytes.length < 16) return { code: bytes, stripped: false };
  const metaLen = (bytes[bytes.length - 2]! << 8) | bytes[bytes.length - 1]!;
  if (metaLen < 8 || metaLen > 512 || metaLen + 2 > bytes.length) {
    return { code: bytes, stripped: false };
  }
  const metaStart = bytes.length - 2 - metaLen;
  const firstByte = bytes[metaStart]!;
  // Solidity CBOR map header is typically 0xa1..0xa4
  if (firstByte >= 0xa1 && firstByte <= 0xa4) {
    const metaHex = bytesToHex(bytes, metaStart, metaLen);
    // Check for ipfs (69706673), solc (736f6c63), or bzzr (627a7a72) marker
    if (metaHex.includes("69706673") || metaHex.includes("736f6c63") || metaHex.includes("627a7a72")) {
      return { code: bytes.subarray(0, metaStart), stripped: true };
    }
  }
  return { code: bytes, stripped: false };
}

export interface SingleBytecodeScan {
  sizeBytes: number;
  hasMetadataSuffix: boolean;
  push4Selectors: Set<string>;
  selfdestructCount: number;
  delegatecallCount: number;
}

export function scanSingleBytecode(bytecodeHex: string): SingleBytecodeScan {
  const rawBytes = hexToBytes(bytecodeHex);
  if (rawBytes.length === 0) {
    return {
      sizeBytes: 0,
      hasMetadataSuffix: false,
      push4Selectors: new Set(),
      selfdestructCount: 0,
      delegatecallCount: 0
    };
  }

  const { code, stripped } = stripCborMetadata(rawBytes);
  const push4Selectors = new Set<string>();
  let selfdestructCount = 0;
  let delegatecallCount = 0;

  for (let i = 0; i < code.length; i++) {
    const op = code[i]!;

    // PUSH1 (0x60) .. PUSH32 (0x7f): skip immediate data so data bytes are never misread as opcodes
    if (op >= 0x60 && op <= 0x7f) {
      const pushLen = op - 0x5f;
      if (pushLen === 4 && i + 4 < code.length) {
        push4Selectors.add(bytesToHex(code, i + 1, 4));
      } else if (pushLen === 3 && i + 3 < code.length) {
        push4Selectors.add("00" + bytesToHex(code, i + 1, 3));
      }
      i += pushLen;
      continue;
    }

    if (op === 0xff) {
      selfdestructCount++;
    } else if (op === 0xf4) {
      delegatecallCount++;
    }
  }

  return {
    sizeBytes: rawBytes.length,
    hasMetadataSuffix: stripped,
    push4Selectors,
    selfdestructCount,
    delegatecallCount
  };
}

export function analyzeContractBytecode(
  contractBytecodeHex: string,
  implementationBytecodeHex: string | null = null
): BytecodeAnalysis {
  const primary = scanSingleBytecode(contractBytecodeHex);
  const impl = implementationBytecodeHex ? scanSingleBytecode(implementationBytecodeHex) : null;

  const selectorsDetected: SelectorMatch[] = [];
  const seenKeys = new Set<string>();

  const collectSelectors = (scan: SingleBytecodeScan, source: "contract" | "implementation"): void => {
    for (const sel of scan.push4Selectors) {
      const rule = SELECTOR_MAP.get(sel);
      if (!rule) continue;
      const dedupKey = `${rule.selector}:${source}`;
      if (seenKeys.has(dedupKey)) continue;
      seenKeys.add(dedupKey);
      selectorsDetected.push({
        selector: `0x${rule.selector}`,
        signature: rule.signature,
        category: rule.category,
        label: rule.label,
        severity: rule.severity,
        source,
        description: rule.description
      });
    }
  };

  collectSelectors(primary, "contract");
  if (impl) {
    collectSelectors(impl, "implementation");
  }

  const opcodeSignals: OpcodeSignal[] = [];
  if (primary.selfdestructCount > 0) {
    opcodeSignals.push({
      opcode: "0xff",
      mnemonic: "SELFDESTRUCT",
      count: primary.selfdestructCount,
      severity: "critical",
      source: "contract",
      description: "Contract bytecode contains SELFDESTRUCT (0xff), which can permanently destroy code or sweep ETH."
    });
  }
  if (impl && impl.selfdestructCount > 0) {
    opcodeSignals.push({
      opcode: "0xff",
      mnemonic: "SELFDESTRUCT",
      count: impl.selfdestructCount,
      severity: "critical",
      source: "implementation",
      description: "Implementation bytecode contains SELFDESTRUCT (0xff), risking proxy bricking or fund sweep."
    });
  }
  if (primary.delegatecallCount > 0) {
    opcodeSignals.push({
      opcode: "0xf4",
      mnemonic: "DELEGATECALL",
      count: primary.delegatecallCount,
      severity: "high",
      source: "contract",
      description: "Contract bytecode contains DELEGATECALL (0xf4), executing external code in this contract's storage context."
    });
  }
  if (impl && impl.delegatecallCount > 0) {
    opcodeSignals.push({
      opcode: "0xf4",
      mnemonic: "DELEGATECALL",
      count: impl.delegatecallCount,
      severity: "high",
      source: "implementation",
      description: "Implementation bytecode contains DELEGATECALL (0xf4), allowing external logic execution."
    });
  }

  const hasSelfdestruct = primary.selfdestructCount > 0 || (impl ? impl.selfdestructCount > 0 : false);
  const hasDelegatecall = primary.delegatecallCount > 0 || (impl ? impl.delegatecallCount > 0 : false);

  return {
    bytecodeSizeBytes: primary.sizeBytes,
    implementationBytecodeSizeBytes: impl ? impl.sizeBytes : null,
    hasMetadataSuffix: primary.hasMetadataSuffix || Boolean(impl?.hasMetadataSuffix),
    selectorsDetected,
    opcodeSignals,
    hasSelfdestruct,
    hasDelegatecall
  };
}
