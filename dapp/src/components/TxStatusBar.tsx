"use client";
import { explorerTx } from "@/lib/vault/client";
import type { TxStatus } from "@/hooks/useTxRunner";

export function TxStatusBar({ status }: { status: TxStatus }) {
  if (status.kind === "idle") return null;
  if (status.kind === "working")
    return <div className="toast info"><span className="spinner" /> {status.label}: {status.step}</div>;
  if (status.kind === "done")
    return (
      <div className="toast ok">
        ✅ {status.label} thành công —{" "}
        <a href={explorerTx(status.hash)} target="_blank" rel="noreferrer" className="mono">{status.hash.slice(0, 16)}…</a>
      </div>
    );
  return <div className="toast err">❌ {status.label}: {status.message}</div>;
}
