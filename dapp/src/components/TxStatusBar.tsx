"use client";
import { explorerTx } from "@/lib/vault/client";
import type { TxStatus } from "@/hooks/useTxRunner";
import { useNow } from "@/hooks/useNow";

export function TxStatusBar({ status }: { status: TxStatus }) {
  const now = useNow(); // gọi hook trước mọi return sớm (rules of hooks)
  if (status.kind === "idle") return null;
  if (status.kind === "working") {
    const secs = status.since ? Math.max(0, Math.floor((now - status.since) / 1000)) : null;
    return (
      <div className="toast info">
        <span className="spinner" /> {status.label}: {status.step}
        {secs !== null && <span className="mono"> ({secs}s)</span>}
      </div>
    );
  }
  if (status.kind === "done")
    return (
      <div className="toast ok">
        ✅ {status.label} thành công —{" "}
        <a href={explorerTx(status.hash)} target="_blank" rel="noreferrer" className="mono">{status.hash.slice(0, 16)}…</a>
      </div>
    );
  return <div className="toast err">❌ {status.label}: {status.message}</div>;
}
