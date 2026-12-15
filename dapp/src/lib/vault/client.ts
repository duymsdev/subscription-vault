"use client";
/** Khởi tạo context dùng trong trình duyệt. */
import { BlockfrostProvider } from "@meshsdk/core";
import deploymentJson from "@/config/deployment.json";
import type { Deployment } from "./deployment";
import { buildVaultScript } from "./script";
import type { TxContext } from "./tx";

export const deployment = (deploymentJson as Partial<Deployment>).scriptHash
  ? (deploymentJson as Deployment)
  : null;

let cached: { ctx: TxContext; provider: BlockfrostProvider } | null = null;

export function getClient() {
  if (!deployment) throw new Error("Chưa deploy — chạy `npm run cli -- setup` trước");
  if (cached) return cached;
  const provider = new BlockfrostProvider(`${window.location.origin}/api/blockfrost`);
  const script = buildVaultScript({
    seedTxHash: deployment.seedTxHash,
    seedIndex: deployment.seedIndex,
    providerAddress: deployment.providerAddress,
  });
  cached = { provider, ctx: { script, fetcher: provider, refScript: deployment.refScript } };
  return cached;
}

export const explorerTx = (h: string) => `https://preprod.cexplorer.io/tx/${h}`;

/** Đổi lỗi kỹ thuật sang thông báo thân thiện. */
export function friendlyError(e: unknown): string {
  const m = String((e as any)?.info ?? (e as any)?.message ?? e);
  if (/declin|reject|cancel/i.test(m)) return "Bạn đã từ chối ký giao dịch.";
  if (/insufficient|not enough|UTxO Balance/i.test(m)) return "Số dư ví không đủ (cần cả phí giao dịch & collateral).";
  if (/collateral/i.test(m)) return "Ví cần bật/đặt collateral (~5 ADA) để chạy smart contract.";
  if (/OutsideValidityInterval/i.test(m)) return "Giao dịch hết hiệu lực thời gian, hãy thử lại.";
  if (/BadInputs|already spent/i.test(m)) return "UTxO đã bị tiêu bởi giao dịch khác — hãy làm mới và thử lại.";
  if (/sớm|Chưa tới hạn/i.test(m)) return "Chưa tới hạn thu phí — không thể thu sớm.";
  if (/script|evaluat|validator/i.test(m)) return "Validator từ chối giao dịch (dữ liệu không hợp lệ).";
  return m.length > 220 ? m.slice(0, 220) + "…" : m;
}
