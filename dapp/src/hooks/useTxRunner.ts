"use client";
/**
 * Chạy 1 giao dịch: build → ký → submit → chờ confirm.
 * - `busy` khóa toàn bộ nút → chống bấm đúp gửi 2 tx tiêu cùng UTxO.
 * - Lỗi được dịch sang thông báo thân thiện.
 */
import { useCallback, useRef, useState } from "react";
import { useWallet } from "@/components/WalletProvider";
import { friendlyError, getClient } from "@/lib/vault/client";
import type { BuiltTx } from "@/lib/vault/tx";

export type TxStatus =
  | { kind: "idle" }
  | { kind: "working"; label: string; step: string; since?: number }
  | { kind: "done"; label: string; hash: string }
  | { kind: "error"; label: string; message: string };

export function useTxRunner(onConfirmed?: () => void) {
  const { wallet, refresh } = useWallet();
  const [status, setStatus] = useState<TxStatus>({ kind: "idle" });
  const lock = useRef(false); // ref chứ không phải state: chặn cả 2 click trong cùng 1 frame

  const run = useCallback(
    async (label: string, build: () => Promise<BuiltTx>) => {
      if (lock.current || !wallet) return;
      lock.current = true;
      try {
        setStatus({ kind: "working", label, step: "Đang dựng giao dịch…" });
        const t = await build();
        setStatus({ kind: "working", label, step: "Chờ ký trên ví…" });
        const signed = await wallet.signTx(t.unsignedTx);
        setStatus({ kind: "working", label, step: "Đang gửi…" });
        const hash = await wallet.submitTx(signed);
        // Preprod ~20s/block nhưng dao động mạnh; thêm độ trễ index của Blockfrost → có thể 1–2 phút.
        // Hiện đồng hồ đếm để người dùng biết app không bị treo.
        setStatus({ kind: "working", label, step: `Chờ xác nhận on-chain (thường 20s–2 phút)… ${hash.slice(0, 10)}`, since: Date.now() });
        await new Promise<void>((res) => getClient().provider.onTxConfirmed(hash, res, 60));
        setStatus({ kind: "done", label, hash });
        await refresh();
        onConfirmed?.();
      } catch (e) {
        setStatus({ kind: "error", label, message: friendlyError(e) });
      } finally {
        lock.current = false;
      }
    },
    [wallet, refresh, onConfirmed],
  );

  return { run, status, busy: status.kind === "working" };
}
