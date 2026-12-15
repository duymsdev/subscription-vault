"use client";
import { useMemo, useState } from "react";
import { useWallet, WalletButton } from "./WalletProvider";
import { TxStatusBar } from "./TxStatusBar";
import { useTxRunner } from "@/hooks/useTxRunner";
import { useVaults } from "@/hooks/useVaults";
import { fmtCountdown, useNow } from "@/hooks/useNow";
import { deployment, getClient } from "@/lib/vault/client";
import { buildBatchCollectTx, buildChargeTx } from "@/lib/vault/tx";
import { classify, minUtxo, tierOf, type VaultStatus } from "@/lib/vault/protocol";

const LABEL: Record<VaultStatus, string> = {
  active: "Còn hạn",
  "due-funded": "Đến hạn (Đủ số dư)",
  "due-underfunded": "Đến hạn (Thiếu số dư)",
};

/** ~290k mem/vault → 30 vault ≈ 62% max tx mem (14M), ~10KB < 16KB max tx size. Đo ở tests/e2e.test.ts. */
const MAX_BATCH = 30;

export default function ProviderDashboard() {
  const { address, walletCtx } = useWallet();
  const { vaults, reload, loading, error } = useVaults(15_000);
  const { run, status, busy } = useTxRunner(reload);
  const now = useNow();
  const [filter, setFilter] = useState<VaultStatus | "all">("all");

  const rows = useMemo(
    () => vaults.map((v) => ({ v, ...classify(v.state, v.lovelace, now, minUtxo()) })),
    [vaults, now],
  );
  if (!deployment) return <p className="err">Chưa có deployment.</p>;

  const isProvider = address === deployment.providerAddress;
  const dueFunded = rows.filter((r) => r.status === "due-funded");
  const shown = filter === "all" ? rows : rows.filter((r) => r.status === filter);
  const batch = dueFunded.slice(0, MAX_BATCH);
  const batchTotal = batch.reduce((s, r) => s + r.fee, 0);

  return (
    <div className="page">
      <header className="bar">
        <h1>Bảng điều khiển Nhà cung cấp</h1>
        <WalletButton />
      </header>
      {address && !isProvider && <p className="err">Ví đang kết nối không phải Provider — chỉ xem, không thu phí được.</p>}
      <TxStatusBar status={status} />

      <section className="stats">
        {(["all", "active", "due-funded", "due-underfunded"] as const).map((k) => (
          <button key={k} className={`stat ${filter === k ? "sel" : ""}`} onClick={() => setFilter(k)}>
            <b>{k === "all" ? rows.length : rows.filter((r) => r.status === k).length}</b>
            <span>{k === "all" ? "Tất cả" : LABEL[k]}</span>
          </button>
        ))}
      </section>

      <section className="panel">
        <div className="row between">
          <h2>Danh sách thuê bao</h2>
          <button
            disabled={!isProvider || busy || batch.length === 0}
            onClick={() =>
              run(`Batch Collect ${batch.length} gói`, async () =>
                buildBatchCollectTx(getClient().ctx, await walletCtx(), batch.map((r) => r.v)),
              )
            }
          >
            Batch Collect {batch.length} gói ({batchTotal / 1e6} ADA)
          </button>
        </div>
        {loading && <p className="muted">Đang tải…</p>}
        {error && <p className="err">{error}</p>}
        <table>
          <thead>
            <tr><th>Thẻ</th><th>Hạng</th><th>Kỳ đã trả</th><th>Số dư</th><th>Phí kỳ tới</th><th>Hạn</th><th>Trạng thái</th><th /></tr>
          </thead>
          <tbody>
            {shown.map(({ v, status: st, fee }) => (
              <tr key={v.state.memberId}>
                <td>#{v.state.memberId}</td>
                <td>{tierOf(v.state.periodsPaid)}</td>
                <td>{v.state.periodsPaid}</td>
                <td>{(v.lovelace / 1e6).toFixed(2)} ADA</td>
                <td>{fee / 1e6} ADA</td>
                <td>{fmtCountdown(v.state.nextCharge - now)}</td>
                <td><span className={`pill ${st}`}>{LABEL[st]}</span></td>
                <td>
                  <button
                    disabled={!isProvider || busy || st !== "due-funded"}
                    onClick={() =>
                      run(`Thu phí #${v.state.memberId}`, async () => buildChargeTx(getClient().ctx, await walletCtx(), v))
                    }
                  >
                    Thu phí
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </div>
  );
}
