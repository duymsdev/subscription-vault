"use client";
import { discountOf, feeForPeriod, tierImage, tierOf } from "@/lib/vault/protocol";
import type { VaultUtxo } from "@/lib/vault/tx";
import { fmtCountdown, useNow } from "@/hooks/useNow";
import type { ReactNode } from "react";

export function MemberCard({ v, children }: { v: VaultUtxo; children?: ReactNode }) {
  const now = useNow();
  const { memberId, periodsPaid, nextCharge } = v.state;
  const tier = tierOf(periodsPaid);
  const nextFee = feeForPeriod(periodsPaid + 1);
  return (
    <div className={`card tier-${tier.toLowerCase()}`}>
      <div className="card-head">
        <img src={tierImage(periodsPaid)} alt={tier} width={56} height={56} />
        <div>
          <div className="card-title">Member #{memberId}</div>
          <div className="badge">{tier} · giảm {discountOf(periodsPaid)}%</div>
        </div>
      </div>
      <dl>
        <dt>Số kỳ đã thanh toán</dt><dd>{periodsPaid}</dd>
        <dt>Số dư trong Vault</dt><dd>{(v.lovelace / 1e6).toFixed(2)} ADA</dd>
        <dt>Phí kỳ tới ({tierOf(periodsPaid + 1)})</dt><dd>{nextFee / 1e6} ADA</dd>
        <dt>Hạn thu tiếp theo</dt>
        <dd className={nextCharge <= now ? "warn" : ""}>{fmtCountdown(nextCharge - now)}</dd>
      </dl>
      {children}
    </div>
  );
}
