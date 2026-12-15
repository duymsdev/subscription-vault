/**
 * E2E offline: tx builder thật + validator thật (plutus.json) + Scalus evaluator.
 * Mọi tx dưới đây nếu validator từ chối thì `complete()` sẽ throw.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { MeshWallet } from "@meshsdk/core";
import { Emulator } from "./emulator";
import { buildVaultScript, type VaultScript } from "../src/lib/vault/script";
import {
  buildBatchCollectTx,
  buildCancelTx,
  buildChargeTx,
  buildDeployRefScriptTx,
  buildInitTx,
  buildRegisterStakeTx,
  buildSubscribeTx,
  buildTopUpTx,
  fetchCounter,
  fetchVaults,
  type TxContext,
  type WalletCtx,
} from "../src/lib/vault/tx";
import { PERIOD_MS, refNameHex, userNameHex } from "../src/lib/vault/protocol";

const ADA = 1_000_000;
const emu = new Emulator();
let provider: string, alice: string, bob: string;
let script: VaultScript;
let ctx: TxContext;
const stats: Record<string, { fee: bigint; mem: bigint; steps: bigint; size: number }> = {};

async function addr() {
  const w = new MeshWallet({ networkId: 0, key: { type: "mnemonic", words: MeshWallet.brew() as string[] } });
  await w.init();
  return w.getChangeAddress();
}

const wallet = (address: string): WalletCtx => ({ address, utxos: emu.utxosAt(address) });

function record(name: string, t: { fee: bigint; exUnits: { mem: bigint; steps: bigint }; sizeBytes: number }) {
  stats[name] = { fee: t.fee, mem: t.exUnits.mem, steps: t.exUnits.steps, size: t.sizeBytes };
}

const T0 = Date.now();

beforeAll(async () => {
  [provider, alice, bob] = await Promise.all([addr(), addr(), addr()]);
  for (const a of [provider, alice, bob]) {
    emu.fund(a, 2_000 * ADA);
    emu.fund(a, 10 * ADA); // collateral
  }
  const seed = emu.utxosAt(provider)[0];
  script = buildVaultScript({
    seedTxHash: seed.input.txHash,
    seedIndex: seed.input.outputIndex,
    providerAddress: provider,
  });
  ctx = { script, fetcher: emu as any };
}, 60_000);

describe("setup", () => {
  it("init counter (one-shot)", async () => {
    const t = await buildInitTx(ctx, wallet(provider));
    record("init", t);
    emu.apply(t.unsignedTx);
    expect((await fetchCounter(ctx)).nextId).toBe(1);
  });

  it("deploy reference script + dùng cho các tx sau", async () => {
    const t = await buildDeployRefScriptTx(ctx, wallet(provider));
    const h = emu.apply(t.unsignedTx);
    ctx = { ...ctx, refScript: { txHash: h, outputIndex: 0, scriptSize: String(script.cbor.length / 2) } };
  });

  it("register stake credential (publish handler)", async () => {
    const t = await buildRegisterStakeTx(ctx, wallet(provider));
    record("register", t);
    emu.apply(t.unsignedTx);
  });
});

describe("luồng nghiệp vụ", () => {
  it("Subscribe: Member #1, #2, #3 tự tăng", async () => {
    for (const [who, i] of [[alice, 1], [bob, 2], [alice, 3]] as const) {
      const t = await buildSubscribeTx(ctx, wallet(who), { depositLovelace: 60 * ADA, nowMs: T0 });
      expect(t.memberId).toBe(i);
      record(`subscribe#${i}`, t);
      emu.apply(t.unsignedTx);
    }
    const vaults = await fetchVaults(ctx);
    expect(vaults.map((v) => v.state.memberId)).toEqual([1, 2, 3]);
    expect(vaults.every((v) => v.state.periodsPaid === 1)).toBe(true);
    // User NFT nằm trong ví người đăng ký
    expect(emu.utxosAt(bob).some((u) => u.output.amount.some((a) => a.unit === script.hash + userNameHex(2)))).toBe(true);
  });

  it("TopUp hộ người khác (bob nạp cho #1)", async () => {
    const v1 = (await fetchVaults(ctx))[0];
    const t = await buildTopUpTx(ctx, wallet(bob), v1, 25 * ADA);
    record("topup", t);
    emu.apply(t.unsignedTx);
    expect((await fetchVaults(ctx))[0].lovelace).toBe(v1.lovelace + 25 * ADA);
  });

  it("Charge sớm bị chặn ngay từ off-chain", async () => {
    const v1 = (await fetchVaults(ctx))[0];
    await expect(buildChargeTx(ctx, wallet(provider), v1, T0 + 60_000)).rejects.toThrow(/sớm/);
  });

  it("Charge đúng hạn (kỳ 2, Bronze 10 ADA) & thu trễ (không truy thu)", async () => {
    let v1 = (await fetchVaults(ctx))[0];
    const t1 = await buildChargeTx(ctx, wallet(provider), v1, v1.state.nextCharge + 5_000);
    record("charge-ontime", t1);
    emu.apply(t1.unsignedTx);
    v1 = (await fetchVaults(ctx))[0];
    expect(v1.state.periodsPaid).toBe(2);

    // Trễ 3 chu kỳ → chỉ thu 1 kỳ (Silver 9 ADA), hạn mới tính từ lúc thu
    const late = v1.state.nextCharge + 3 * PERIOD_MS;
    const before = v1.lovelace;
    const t2 = await buildChargeTx(ctx, wallet(provider), v1, late);
    expect(t2.charged).toBe(9 * ADA);
    record("charge-late-upgrade", t2);
    emu.apply(t2.unsignedTx);
    v1 = (await fetchVaults(ctx))[0];
    expect(v1.state.periodsPaid).toBe(3);
    expect(v1.lovelace).toBe(before - 9 * ADA);
    expect(v1.state.nextCharge).toBeGreaterThan(late + PERIOD_MS - 120_000);
  });

  it("Batch Collect 3 vault trong 1 tx", async () => {
    const vaults = await fetchVaults(ctx);
    const now = Math.max(...vaults.map((v) => v.state.nextCharge)) + 1_000;
    const t = await buildBatchCollectTx(ctx, wallet(provider), vaults, now);
    expect(t.count).toBe(3);
    expect(t.charged).toBe(9 * ADA + 10 * ADA + 10 * ADA); // #1 kỳ 4 Silver, #2/#3 kỳ 2 Bronze
    record("batch-3", t);
    emu.apply(t.unsignedTx);
    const after = await fetchVaults(ctx);
    expect(after.map((v) => v.state.periodsPaid)).toEqual([4, 2, 2]);
  });

  it("Cancel: bob hủy #2, đốt cặp thẻ, nhận lại ADA", async () => {
    const v2 = (await fetchVaults(ctx)).find((v) => v.state.memberId === 2)!;
    // alice không giữ thẻ #2 → không dựng được tx
    await expect(buildCancelTx(ctx, wallet(alice), v2)).rejects.toThrow(/User NFT/);
    const t = await buildCancelTx(ctx, wallet(bob), v2);
    record("cancel", t);
    emu.apply(t.unsignedTx);
    const left = await fetchVaults(ctx);
    expect(left.map((v) => v.state.memberId)).toEqual([1, 3]);
    const all = [...emu.utxos.values()].flatMap((u) => u.output.amount.map((a) => a.unit));
    expect(all).not.toContain(script.hash + refNameHex(2));
    expect(all).not.toContain(script.hash + userNameHex(2));
  });

  it("Tấn công: Provider tự dựng tx thu 10 ADA từ vault Silver → script từ chối", async () => {
    const { MeshTxBuilder } = await import("@meshsdk/core");
    const { SpendR, vaultDatum } = await import("../src/lib/vault/protocol");
    const { validity } = await import("../src/lib/vault/tx");
    const v1 = (await fetchVaults(ctx)).find((v) => v.state.memberId === 1)!; // đã trả 4 kỳ → kỳ 5 = 9 ADA
    const now = v1.state.nextCharge + 1_000;
    const tw = validity(now, v1.state.nextCharge);
    const col = emu.utxosAt(provider).find((u) => u.output.amount.length === 1 && Number(u.output.amount[0].quantity) >= 5e6)!;
    const b = new MeshTxBuilder({ fetcher: emu as any, network: "preprod" });
    b.spendingPlutusScriptV3()
      .txIn(v1.utxo.input.txHash, v1.utxo.input.outputIndex, v1.utxo.output.amount, v1.utxo.output.address)
      .txInScript(script.cbor)
      .txInInlineDatumPresent()
      .txInRedeemerValue(SpendR.Charge as any, "JSON")
      .txOut(script.address, [
        { unit: "lovelace", quantity: String(v1.lovelace - 10 * ADA) },
        { unit: script.hash + refNameHex(1), quantity: "1" },
      ])
      .txOutInlineDatumValue(vaultDatum({ memberId: 1, periodsPaid: 5, nextCharge: tw.hiMs + PERIOD_MS }) as any, "JSON")
      .txOut(provider, [{ unit: "lovelace", quantity: String(10 * ADA) }])
      .requiredSignerHash(script.providerPkh)
      .invalidBefore(tw.lowerSlot)
      .invalidHereafter(tw.upperSlot)
      .txInCollateral(col.input.txHash, col.input.outputIndex, col.output.amount, col.output.address)
      .changeAddress(provider)
      .selectUtxosFrom(emu.utxosAt(provider));
    await expect(b.complete()).rejects.toThrow();
  });

  it("Batch scaling: N vault / 1 tx (đo ExUnits để biết giới hạn)", async () => {
    // Tạo thêm vault cho đủ 14
    let have = (await fetchVaults(ctx)).length;
    while (have < 14) {
      const t = await buildSubscribeTx(ctx, wallet(alice), { depositLovelace: 40 * ADA, nowMs: T0 });
      emu.apply(t.unsignedTx);
      have++;
    }
    const all = await fetchVaults(ctx);
    const now = Math.max(...all.map((v) => v.state.nextCharge)) + 1_000;
    const rows: Record<string, unknown>[] = [];
    for (const n of [1, 3, 5, 8, 10, 12, 14]) {
      try {
        const t = await buildBatchCollectTx(ctx, wallet(provider), all.slice(0, n), now);
        rows.push({ n, feeADA: Number(t.fee) / 1e6, perVaultADA: Number(t.fee) / 1e6 / n, mem: Number(t.exUnits.mem), steps: Number(t.exUnits.steps), memPct: (Number(t.exUnits.mem) / 14e6 * 100).toFixed(1) + "%", stepPct: (Number(t.exUnits.steps) / 10e9 * 100).toFixed(1) + "%", bytes: t.sizeBytes });
      } catch (e: any) {
        rows.push({ n, error: String(e?.message ?? e).slice(0, 80) });
      }
    }
    console.table(rows);
    expect(rows[0]).toHaveProperty("feeADA");
  });

  it("in bảng Fee & ExUnits (offline estimate)", () => {
    console.table(
      Object.fromEntries(
        Object.entries(stats).map(([k, v]) => [k, { feeADA: Number(v.fee) / 1e6, mem: Number(v.mem), steps: Number(v.steps), bytes: v.size }]),
      ),
    );
  });
});
