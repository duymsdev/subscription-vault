/**
 * Áp tham số vào validator và suy ra các định danh: policy id == script hash
 * == stake credential (vì là 1 multi-validator).
 */
import {
  applyParamsToScript,
  deserializeAddress,
  integer,
  outputReference,
  pubKeyAddress,
  resolveScriptHash,
  serializePlutusScript,
  serializeRewardAddress,
} from "@meshsdk/core";
import blueprint from "./plutus.json" with { type: "json" };
import { BASE_FEE, PERIOD_MS } from "./protocol";

export interface ProtocolParams {
  seedTxHash: string;
  seedIndex: number;
  providerAddress: string; // bech32
  periodMs?: number;
  baseFee?: number;
}

export interface VaultScript {
  cbor: string;
  hash: string; // = policyId
  address: string; // địa chỉ vault (không stake credential)
  rewardAddress: string; // dùng cho withdraw-zero
  providerPkh: string;
  params: Required<ProtocolParams>;
}

const NETWORK_ID = 0; // Preprod/testnet

export function buildVaultScript(p: ProtocolParams): VaultScript {
  const params = { periodMs: PERIOD_MS, baseFee: BASE_FEE, ...p };
  const v = blueprint.validators.find((x) => x.title.endsWith(".mint"));
  if (!v) throw new Error("plutus.json thiếu validator — chạy `aiken build` rồi `npm run sync:blueprint`");

  const provider = deserializeAddress(params.providerAddress);
  if (!provider.pubKeyHash) throw new Error("Provider phải là địa chỉ ví (key hash), không phải script");

  const providerData = pubKeyAddress(
    provider.pubKeyHash,
    provider.stakeCredentialHash || undefined,
  );

  const cbor = applyParamsToScript(
    v.compiledCode,
    [
      outputReference(params.seedTxHash, params.seedIndex),
      providerData,
      integer(params.periodMs),
      integer(params.baseFee),
    ],
    "JSON",
  );
  const hash = resolveScriptHash(cbor, "V3");
  const { address } = serializePlutusScript({ code: cbor, version: "V3" }, undefined, NETWORK_ID);
  const rewardAddress = serializeRewardAddress(hash, true, NETWORK_ID);
  return { cbor, hash, address, rewardAddress, providerPkh: provider.pubKeyHash, params };
}
