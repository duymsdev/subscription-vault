"use client";
import { useMemo, useState } from "react";
import { useWallet, WalletButton } from "./WalletProvider";
import { MemberCard } from "./MemberCard";
import { TxStatusBar } from "./TxStatusBar";
import { useTxRunner } from "@/hooks/useTxRunner";
import { useVaults } from "@/hooks/useVaults";
import { deployment, getClient } from "@/lib/vault/client";
import { buildCancelTx, buildSubscribeTx, buildTopUpTx, type VaultUtxo } from "@/lib/vault/tx";
import { LABEL_USER, feeForPeriod } from "@/lib/vault/protocol";
import { hexToString } from "@meshsdk/core";

const MIN_DEPOSIT_ADA = 5;

export default function SubscriberPortal() {
  const { address, utxos, walletCtx } = useWallet();
  const { vaults, reload, loading, error } = useVaults();
  const { run, status, busy } = useTxRunner(reload);
  const [deposit, setDeposit] = useState("50");
  const [search, setSearch] = useState("");

  // Member id của các User NFT (222) trong ví
  const myIds = useMemo(() => {
    if (!deployment) return new Set<number>();
    const prefix = deployment.scriptHash + LABEL_USER;
    const ids = utxos.flatMap((u) =>
      u.output.amount
        .filter((a) => a.unit.startsWith(prefix))
        .map((a) => Number(hexToString(a.unit.slice(prefix.length)).replace("Member", ""))),
    );
    return new Set(ids);
  }, [utxos]);

  const mine = vaults.filter((v) => myIds.has(v.state.memberId));
  const found = search ? vaults.find((v) => v.state.memberId === Number(search.replace(/\D/g, ""))) : undefined;

  if (!deployment) return <p className="err">Chưa có deployment — chạy <code>npm run cli -- setup</code>.</p>;

  const depositAda = Number(deposit);
  const depositOk = Number.isFinite(depositAda) && depositAda >= MIN_DEPOSIT_ADA;

  return (
    <div className="page">
      <header className="bar">
        <h1>Cổng Khách hàng</h1>
        <WalletButton />
      </header>
      <TxStatusBar status={status} />

      <section className="panel">
        <h2>Đăng ký gói mới</h2>
        <p className="muted">
          Thanh toán ngay kỳ 1 ({feeForPeriod(1) / 1e6} ADA) cho Nhà cung cấp và khóa ngân sách trả trước vào Vault.
          Bạn nhận thẻ thành viên CIP-68 (222) có số thứ tự tự tăng.
        </p>
        <div className="row">
          <label>
            Ngân sách trả trước (ADA)
            <input type="number" min={MIN_DEPOSIT_ADA} value={deposit} onChange={(e) => setDeposit(e.target.value)} />
          </label>
          <button
            disabled={!address || busy || !depositOk}
            onClick={() =>
              run("Đăng ký", async () =>
                buildSubscribeTx(getClient().ctx, await walletCtx(), { depositLovelace: Math.round(depositAda * 1e6) }),
              )
            }
          >
            Đăng ký ({(feeForPeriod(1) / 1e6 + (depositOk ? depositAda : 0)).toFixed(0)} ADA)
          </button>
        </div>
        {!depositOk && <p className="err">Ngân sách tối thiểu {MIN_DEPOSIT_ADA} ADA (để Vault đủ min-UTxO).</p>}
      </section>

      <section className="panel">
        <h2>Thẻ hội viên của tôi</h2>
        {!address && <p className="muted">Kết nối ví để xem thẻ.</p>}
        {address && loading && <p className="muted">Đang tải…</p>}
        {error && <p className="err">{error}</p>}
        {address && !loading && mine.length === 0 && <p className="muted">Ví chưa có thẻ nào.</p>}
        <div className="grid">
          {mine.map((v) => (
            <MemberCard key={v.state.memberId} v={v}>
              <VaultActions v={v} busy={busy} canCancel onTopUp={(amt) =>
                run(`Nạp thêm #${v.state.memberId}`, async () => buildTopUpTx(getClient().ctx, await walletCtx(), v, amt))
              } onCancel={() =>
                run(`Hủy gói #${v.state.memberId}`, async () => buildCancelTx(getClient().ctx, await walletCtx(), v))
              } />
            </MemberCard>
          ))}
        </div>
      </section>

      <section className="panel">
        <h2>Tìm Vault theo số thẻ & nạp hộ</h2>
        <input placeholder="Member #…" value={search} onChange={(e) => setSearch(e.target.value)} />
        {search && !found && <p className="muted">Không tìm thấy vault.</p>}
        {found && (
          <div className="grid">
            <MemberCard v={found}>
              <VaultActions v={found} busy={busy || !address} onTopUp={(amt) =>
                run(`Nạp hộ #${found.state.memberId}`, async () => buildTopUpTx(getClient().ctx, await walletCtx(), found, amt))
              } />
            </MemberCard>
          </div>
        )}
      </section>
    </div>
  );
}

function VaultActions({ v, busy, canCancel, onTopUp, onCancel }: {
  v: VaultUtxo; busy: boolean; canCancel?: boolean; onTopUp: (lovelace: number) => void; onCancel?: () => void;
}) {
  const [amt, setAmt] = useState("10");
  const n = Number(amt);
  return (
    <div className="actions">
      <input type="number" min={1} value={amt} onChange={(e) => setAmt(e.target.value)} />
      <button disabled={busy || !(n > 0)} onClick={() => onTopUp(Math.round(n * 1e6))}>Nạp thêm</button>
      {canCancel && (
        <button
          className="danger"
          disabled={busy}
          onClick={() => {
            if (confirm(`Hủy gói Member #${v.state.memberId}? Thẻ sẽ bị đốt và ${(v.lovelace / 1e6).toFixed(2)} ADA trả về ví.`)) onCancel?.();
          }}
        >
          Hủy gói
        </button>
      )}
    </div>
  );
}
