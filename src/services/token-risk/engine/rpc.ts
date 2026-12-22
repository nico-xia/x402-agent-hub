import type { FetchLike, ProxyInfo, TokenMetadata } from "../types.ts";

// EIP-1967 Standard Proxy Storage Slots
// bytes32(uint256(keccak256('eip1967.proxy.implementation')) - 1)
export const EIP1967_IMPLEMENTATION_SLOT = "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc";
// bytes32(uint256(keccak256('eip1967.proxy.admin')) - 1)
export const EIP1967_ADMIN_SLOT = "0xb53127684a568b3173ae13b9f8a6016e243e63b6e8ee1178d6a717850b5d6103";
// bytes32(uint256(keccak256('eip1967.proxy.beacon')) - 1)
export const EIP1967_BEACON_SLOT = "0xa3f0ad74e5423aebfd80d3ef4346578335a9a72aeaee59ff6cb3582b35133d50";

// Standard ERC-20 & Ownable call selectors
export const ERC20_CALL_SELECTORS = {
  name: "0x06fdde03",
  symbol: "0x95d89b41",
  decimals: "0x313ce567",
  totalSupply: "0x18160ddd",
  owner: "0x8da5cb5b"
} as const;

export const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";

export interface RpcCallOptions {
  fetchFn?: FetchLike;
  timeoutMs?: number;
}

interface JsonRpcResponse {
  jsonrpc?: string;
  id?: number;
  result?: unknown;
  error?: { code?: number; message?: string; data?: unknown };
}

export async function jsonRpcCall(
  rpcUrl: string,
  method: string,
  params: unknown[],
  options: RpcCallOptions = {}
): Promise<string> {
  const fetchFn = options.fetchFn ?? fetch;
  const timeoutMs = options.timeoutMs ?? 12_000;

  const res = await fetchFn(rpcUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json"
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method,
      params
    }),
    signal: AbortSignal.timeout(timeoutMs)
  });

  if (!res.ok) {
    throw new Error(`RPC HTTP ${res.status} for ${method}`);
  }

  const data = (await res.json()) as JsonRpcResponse;
  if (data.error) {
    throw new Error(`RPC error (${data.error.code ?? "unknown"}): ${data.error.message ?? "Unknown error"}`);
  }
  if (typeof data.result !== "string") {
    throw new Error(`Unexpected RPC result type for ${method}`);
  }
  return data.result;
}

export async function ethGetCode(rpcUrl: string, address: string, options: RpcCallOptions = {}): Promise<string> {
  return jsonRpcCall(rpcUrl, "eth_getCode", [address, "latest"], options);
}

export async function ethGetStorageAt(
  rpcUrl: string,
  address: string,
  slot: string,
  options: RpcCallOptions = {}
): Promise<string | null> {
  try {
    return await jsonRpcCall(rpcUrl, "eth_getStorageAt", [address, slot, "latest"], options);
  } catch {
    return null;
  }
}

export async function ethCall(
  rpcUrl: string,
  to: string,
  data: string,
  options: RpcCallOptions = {}
): Promise<string | null> {
  try {
    return await jsonRpcCall(rpcUrl, "eth_call", [{ to, data }, "latest"], options);
  } catch {
    return null;
  }
}

function stripHexPrefix(hex: string): string {
  return hex.startsWith("0x") || hex.startsWith("0X") ? hex.slice(2) : hex;
}

function hexToBytes(hex: string): Uint8Array {
  const clean = stripHexPrefix(hex);
  if (clean.length === 0 || clean.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(clean)) {
    return new Uint8Array(0);
  }
  const bytes = new Uint8Array(clean.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

export function decodeAbiAddress(hex: string | null): string | null {
  if (!hex) return null;
  const clean = stripHexPrefix(hex).toLowerCase();
  if (clean.length < 40 || !/^[0-9a-f]+$/.test(clean)) return null;
  const addr = `0x${clean.slice(-40)}`;
  return addr;
}

export function decodeNonZeroAddress(hex: string | null): string | null {
  const addr = decodeAbiAddress(hex);
  if (!addr || addr === ZERO_ADDRESS) return null;
  return addr;
}

export function decodeAbiUint256(hex: string | null): bigint | null {
  if (!hex) return null;
  const clean = stripHexPrefix(hex);
  if (clean.length === 0 || clean.length > 64 || !/^[0-9a-fA-F]+$/.test(clean)) return null;
  try {
    return BigInt(`0x${clean}`);
  } catch {
    return null;
  }
}

export function decodeAbiStringOrBytes32(hex: string | null): string | null {
  if (!hex) return null;
  const clean = stripHexPrefix(hex);
  if (clean.length === 0 || clean.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(clean)) return null;

  const bytes = hexToBytes(clean);
  if (bytes.length === 0) return null;

  // Standard ABI-encoded dynamic string: 32-byte offset + 32-byte length + UTF-8 data
  if (bytes.length >= 64) {
    try {
      const offset = Number(BigInt(`0x${clean.slice(0, 64)}`));
      if (Number.isSafeInteger(offset) && offset >= 32 && offset + 32 <= bytes.length) {
        const lenHex = clean.slice(offset * 2, (offset + 32) * 2);
        const strLen = Number(BigInt(`0x${lenHex}`));
        const dataStart = offset + 32;
        if (Number.isSafeInteger(strLen) && strLen >= 0 && dataStart + strLen <= bytes.length) {
          const strBytes = bytes.subarray(dataStart, dataStart + strLen);
          const decoded = new TextDecoder("utf-8", { fatal: false }).decode(strBytes).replace(/\0+$/, "").trim();
          if (decoded.length > 0) return decoded;
        }
      }
    } catch {
      // Fallback to bytes32 decoding
    }
  }

  // Fallback: non-standard bytes32 null-terminated string (e.g. MKR)
  if (bytes.length === 32) {
    let end = bytes.length;
    while (end > 0 && bytes[end - 1] === 0) end--;
    if (end > 0) {
      const decoded = new TextDecoder("utf-8", { fatal: false }).decode(bytes.subarray(0, end)).trim();
      if (/^[\x20-\x7E]+$/.test(decoded)) {
        return decoded;
      }
    }
  }

  return null;
}

export function formatTokenUnits(raw: bigint, decimals: number): string {
  if (decimals <= 0) return raw.toString();
  const factor = 10n ** BigInt(decimals);
  const whole = raw / factor;
  const frac = (raw % factor).toString().padStart(decimals, "0").replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : whole.toString();
}

export function detectEip1167Implementation(bytecodeHex: string): string | null {
  const clean = stripHexPrefix(bytecodeHex).toLowerCase();
  // EIP-1167 minimal proxy pattern: 363d3d373d3d3d363d73<20-byte-impl>5af43d82803e903d91602b57fd5bf3
  const match = clean.match(/363d3d373d3d3d363d73([0-9a-f]{40})5af43d82803e903d91602b57fd5bf3/);
  if (!match) return null;
  const addr = `0x${match[1]}`;
  return addr === ZERO_ADDRESS ? null : addr;
}

export interface OnChainContractSnapshot {
  bytecode: string;
  implementationBytecode: string | null;
  proxy: ProxyInfo;
  token: TokenMetadata;
}

export async function fetchOnChainContractSnapshot(
  rpcUrl: string,
  address: string,
  options: RpcCallOptions = {}
): Promise<OnChainContractSnapshot> {
  const normalizedAddress = address.toLowerCase();
  const bytecode = await ethGetCode(rpcUrl, normalizedAddress, options);
  const cleanCode = stripHexPrefix(bytecode);

  if (cleanCode.length === 0) {
    return {
      bytecode: "0x",
      implementationBytecode: null,
      proxy: {
        isProxy: false,
        standard: null,
        implementation: null,
        admin: null,
        beacon: null
      },
      token: {
        name: null,
        symbol: null,
        decimals: null,
        totalSupplyRaw: null,
        totalSupplyFormatted: null,
        owner: null,
        ownershipRenounced: null
      }
    };
  }

  const [
    implSlotRaw,
    adminSlotRaw,
    beaconSlotRaw,
    nameRaw,
    symbolRaw,
    decimalsRaw,
    totalSupplyRaw,
    ownerRaw
  ] = await Promise.all([
    ethGetStorageAt(rpcUrl, normalizedAddress, EIP1967_IMPLEMENTATION_SLOT, options),
    ethGetStorageAt(rpcUrl, normalizedAddress, EIP1967_ADMIN_SLOT, options),
    ethGetStorageAt(rpcUrl, normalizedAddress, EIP1967_BEACON_SLOT, options),
    ethCall(rpcUrl, normalizedAddress, ERC20_CALL_SELECTORS.name, options),
    ethCall(rpcUrl, normalizedAddress, ERC20_CALL_SELECTORS.symbol, options),
    ethCall(rpcUrl, normalizedAddress, ERC20_CALL_SELECTORS.decimals, options),
    ethCall(rpcUrl, normalizedAddress, ERC20_CALL_SELECTORS.totalSupply, options),
    ethCall(rpcUrl, normalizedAddress, ERC20_CALL_SELECTORS.owner, options)
  ]);

  const eip1967Impl = decodeNonZeroAddress(implSlotRaw);
  const eip1967Admin = decodeNonZeroAddress(adminSlotRaw);
  const eip1967Beacon = decodeNonZeroAddress(beaconSlotRaw);
  const eip1167Impl = eip1967Impl ? null : detectEip1167Implementation(bytecode);

  const implementation = eip1967Impl ?? eip1167Impl;
  const proxyStandard: ProxyInfo["standard"] = eip1967Impl || eip1967Admin || eip1967Beacon
    ? "EIP-1967"
    : eip1167Impl
      ? "EIP-1167"
      : null;
  const isProxy = Boolean(proxyStandard);

  let implementationBytecode: string | null = null;
  if (implementation && implementation !== normalizedAddress) {
    try {
      const implCode = await ethGetCode(rpcUrl, implementation, options);
      if (stripHexPrefix(implCode).length > 0) {
        implementationBytecode = implCode;
      }
    } catch {
      implementationBytecode = null;
    }
  }

  const name = decodeAbiStringOrBytes32(nameRaw);
  const symbol = decodeAbiStringOrBytes32(symbolRaw);
  const decimalsBig = decodeAbiUint256(decimalsRaw);
  const decimals = decimalsBig !== null && decimalsBig <= 255n ? Number(decimalsBig) : null;
  const supplyBig = decodeAbiUint256(totalSupplyRaw);
  const totalSupplyFormatted =
    supplyBig !== null && decimals !== null ? formatTokenUnits(supplyBig, decimals) : null;

  const ownerDecoded = decodeAbiAddress(ownerRaw);
  const ownershipRenounced = ownerDecoded === null ? null : ownerDecoded === ZERO_ADDRESS;
  const owner = ownerDecoded && ownerDecoded !== ZERO_ADDRESS ? ownerDecoded : null;

  return {
    bytecode,
    implementationBytecode,
    proxy: {
      isProxy,
      standard: proxyStandard,
      implementation,
      admin: eip1967Admin,
      beacon: eip1967Beacon
    },
    token: {
      name,
      symbol,
      decimals,
      totalSupplyRaw: supplyBig !== null ? supplyBig.toString() : null,
      totalSupplyFormatted,
      owner,
      ownershipRenounced
    }
  };
}
