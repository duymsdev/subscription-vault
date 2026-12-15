/**
 * Quy tắc nghiệp vụ "thuần" (không I/O) — PHẢI khớp 1:1 với on-chain
 * (onchain/lib/subscription/utils.ak). Mọi sai lệch (thứ tự key metadata,
 * kiểu dữ liệu...) sẽ làm datum khác → validator từ chối.
 */
import {
  assocMap,
  builtinByteString,
  conStr,
  conStr0,
  conStr1,
  integer,
  stringToHex,
  type Data,
} from "@meshsdk/core";

export const PERIOD_MS = 600_000; // 10 phút
export const BASE_FEE = 10_000_000; // 10 ADA
export const MAX_VALIDITY_WINDOW_MS = 300_000; // khớp utils.max_validity_window
export const CIP68_VERSION = 1;

export const LABEL_REF = "000643b0"; // CIP-67 (100)
export const LABEL_USER = "000de140"; // CIP-67 (222)
export const COUNTER_NAME_HEX = stringToHex("SubVaultCounter");

export type Tier = "Bronze" | "Silver" | "Gold";

/** % giảm cho kỳ thứ k (1-indexed). */
export const discountOf = (k: number): number => (k >= 6 ? 20 : k >= 3 ? 10 : 0);
export const tierOf = (k: number): Tier => (k >= 6 ? "Gold" : k >= 3 ? "Silver" : "Bronze");
/** Phí thực thu cho kỳ thứ k — dùng phép chia nguyên giống on-chain. */
export const feeForPeriod = (k: number, baseFee = BASE_FEE): number =>
  Math.floor((baseFee * (100 - discountOf(k))) / 100);

export const tierImage = (k: number): string =>
  `https://placehold.co/512x512/png?text=${tierOf(k).toUpperCase()}`;

// ------------------------------------------------------------- Token names

export const tokenBodyHex = (memberId: number) => stringToHex(`Member${memberId}`);
export const refNameHex = (memberId: number) => LABEL_REF + tokenBodyHex(memberId);
export const userNameHex = (memberId: number) => LABEL_USER + tokenBodyHex(memberId);

// ------------------------------------------------------------- Datums (JSON)

export interface VaultState {
  memberId: number;
  periodsPaid: number;
  nextCharge: number; // POSIX ms
}

const bytes = (s: string) => builtinByteString(stringToHex(s));

/**
 * Datum CIP-68 của vault. Thứ tự key PHẢI giống `utils.vault_datum`:
 * name, image, tier, member_id, periods_paid, discount, next_charge.
 */
export function vaultDatum({ memberId, periodsPaid, nextCharge }: VaultState) {
  return conStr0([
    assocMap([
      [bytes("name"), bytes(`Member #${memberId}`)],
      [bytes("image"), bytes(tierImage(periodsPaid))],
      [bytes("tier"), bytes(tierOf(periodsPaid))],
      [bytes("member_id"), integer(memberId)],
      [bytes("periods_paid"), integer(periodsPaid)],
      [bytes("discount"), integer(discountOf(periodsPaid))],
      [bytes("next_charge"), integer(nextCharge)],
    ] as [any, any][]),
    integer(CIP68_VERSION),
    conStr0([integer(memberId), integer(periodsPaid), integer(nextCharge)]),
  ]);
}

export const counterDatum = (nextId: number) => conStr1([integer(nextId)]);

// Redeemers (index constructor khớp types.ak)
export const MintR = {
  InitCounter: conStr0([]),
  Subscribe: conStr1([]),
  Burn: conStr(2, []),
} as const;
export const SpendR = {
  TopUp: conStr0([]),
  Charge: conStr1([]),
  BatchCharge: conStr(2, []),
  Cancel: conStr(3, []),
} as const;
export const VoidR = conStr0([]);

// ------------------------------------------------------------- Parsing

/** Plutus data đã giải mã (dạng JSON của Mesh `deserializeDatum`). */
type PD = any;

const toNum = (v: PD): number => Number(v.int);

export type ParsedDatum =
  | { kind: "vault"; state: VaultState; tier: Tier }
  | { kind: "counter"; nextId: number };

export function parseDatum(d: PD): ParsedDatum | null {
  try {
    if (d.constructor === 1 || d.constructor === 1n) {
      return { kind: "counter", nextId: toNum(d.fields[0]) };
    }
    const extra = d.fields[2];
    const state = {
      memberId: toNum(extra.fields[0]),
      periodsPaid: toNum(extra.fields[1]),
      nextCharge: toNum(extra.fields[2]),
    };
    return { kind: "vault", state, tier: tierOf(state.periodsPaid) };
  } catch {
    return null;
  }
}

// ------------------------------------------------------------- Status

export type VaultStatus = "active" | "due-funded" | "due-underfunded";

/**
 * Phân loại cho Provider Dashboard.
 *  - active          : chưa tới hạn
 *  - due-funded      : tới hạn và sau khi trừ phí vault vẫn >= min-UTxO
 *  - due-underfunded : tới hạn nhưng không đủ phí + min-UTxO cho continuing output
 */
export function classify(
  state: VaultState,
  lovelace: number,
  nowMs: number,
  minUtxoLovelace: number,
): { status: VaultStatus; fee: number } {
  const fee = feeForPeriod(state.periodsPaid + 1);
  if (nowMs < state.nextCharge) return { status: "active", fee };
  return {
    status: lovelace - fee >= minUtxoLovelace ? "due-funded" : "due-underfunded",
    fee,
  };
}

/**
 * Ước lượng min-UTxO (Babbage/Conway): (160 + size(output)) * coinsPerUTxOByte.
 * `outputSizeBytes` lấy từ CBOR output thật (xem tx.ts) hoặc ước lượng ~ 600 byte
 * cho vault (address 29B + value có 1 NFT + inline datum ~400B).
 */
export const minUtxo = (outputSizeBytes = VAULT_OUTPUT_BYTES, coinsPerUtxoByte = 4310) =>
  (160 + outputSizeBytes) * coinsPerUtxoByte;

/**
 * Kích thước CBOR ước lượng (dư an toàn) của 1 vault output: address 29B +
 * value (ADA + 1 NFT) ~60B + inline datum CIP-68 ~175-200B (+ dư an toàn). Dư → có thể xếp nhầm
 * một vault "sát nút" vào nhóm Thiếu, nhưng không bao giờ xếp nhầm ngược lại.
 */
export const VAULT_OUTPUT_BYTES = 350;

export type { Data };
