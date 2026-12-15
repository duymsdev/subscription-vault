/**
 * Tx builders (MeshJS) cho mọi hành động. Dùng chung cho CLI (MeshWallet) và
 * Frontend (BrowserWallet / CIP-30). Hàm chỉ trả về unsigned tx + thống kê;
 * việc ký & submit do caller làm → dễ test offline.
 */
import {
  MeshTxBuilder,
  SLOT_CONFIG_NETWORK,
  deserializeDatum,
  slotToBeginUnixTime,
  unixTimeToEnclosingSlot,
  type Asset,
  type IEvaluator,
  type IFetcher,
  type UTxO,
} from "@meshsdk/core";
import {
  COUNTER_NAME_HEX,
  MAX_VALIDITY_WINDOW_MS,
  MintR,
  PERIOD_MS,
  SpendR,
  VoidR,
  counterDatum,
  feeForPeriod,
  parseDatum,
  refNameHex,
  userNameHex,
  vaultDatum,
  type VaultState,
} from "./protocol";
import type { VaultScript } from "./script";

// ===================================================================== Types

export interface RefScript {
  txHash: string;
  outputIndex: number;
  scriptSize: string; // số byte của script (Mesh cần để tính phí ref script)
}

export interface TxContext {
  script: VaultScript;
  fetcher: IFetcher;
  /** undefined → Mesh tự đánh giá offline (Scalus); có thể truyền BlockfrostProvider. */
  evaluator?: IEvaluator;
  refScript?: RefScript;
}

export interface WalletCtx {
  address: string;
  utxos: UTxO[];
  collateral?: UTxO;
}

export interface BuiltTx {
  unsignedTx: string;
  fee: bigint;
  exUnits: { mem: bigint; steps: bigint };
  sizeBytes: number;
}

export interface VaultUtxo {
  utxo: UTxO;
  state: VaultState;
  lovelace: number;
}

// ===================================================================== Time

const SLOT_CFG = SLOT_CONFIG_NETWORK.preprod;
export const toSlot = (ms: number) => unixTimeToEnclosingSlot(ms, SLOT_CFG);
export const slotMs = (slot: number) => slotToBeginUnixTime(slot, SLOT_CFG);

/**
 * "Bây giờ" theo CHAIN TIP chứ không theo đồng hồ máy: node kiểm validity range
 * với slot của block mới nhất, thường trễ đồng hồ thật 0-60s (đôi khi hơn), cộng
 * thêm lệch giờ máy tính. Dùng Date.now() dễ gặp OutsideValidityIntervalUTxO.
 */
export async function chainNow(fetcher: IFetcher): Promise<number> {
  const tip = await (fetcher.fetchLatestBlock ? fetcher.fetchLatestBlock().catch(() => null) : null);
  return tip?.slot ? slotMs(Number(tip.slot)) : Date.now() - 60_000;
}

/** Slot nhỏ nhất có thời điểm bắt đầu >= ms. */
const ceilSlot = (ms: number) => {
  const s = toSlot(ms);
  return slotMs(s) < ms ? s + 1 : s;
};

/**
 * Validity range "chặt": lùi 60s để chịu được lệch đồng hồ ví/chain, rộng
 * tổng 240s (< MAX_VALIDITY_WINDOW_MS = 300s mà validator cho phép).
 * `notBeforeMs` dùng khi Charge: lower bound phải >= hạn thu phí.
 */
export function validity(nowMs: number, notBeforeMs = 0) {
  const lowerSlot = Math.max(toSlot(nowMs) - 60, ceilSlot(notBeforeMs));
  const upperSlot = lowerSlot + 240;
  const loMs = slotMs(lowerSlot);
  const hiMs = slotMs(upperSlot);
  if (hiMs - loMs > MAX_VALIDITY_WINDOW_MS) throw new Error("validity window too wide");
  if (loMs > nowMs) throw new Error("Chưa tới hạn thu phí — không thể thu sớm");
  return { lowerSlot, upperSlot, loMs, hiMs };
}

// ===================================================================== Helpers

const lovelaceOf = (amount: Asset[]) =>
  Number(amount.find((a) => a.unit === "lovelace")?.quantity ?? 0);

const ada = (lovelace: number): Asset => ({ unit: "lovelace", quantity: String(lovelace) });

function newBuilder(ctx: TxContext) {
  return new MeshTxBuilder({
    fetcher: ctx.fetcher,
    evaluator: ctx.evaluator,
    network: "preprod",
  });
}

/** Gắn script cho input vừa thêm: ưu tiên reference script (rẻ phí hơn nhiều). */
function withSpendScript(b: MeshTxBuilder, ctx: TxContext) {
  const r = ctx.refScript;
  return r
    ? b.spendingTxInReference(r.txHash, r.outputIndex, r.scriptSize, ctx.script.hash)
    : b.txInScript(ctx.script.cbor);
}

function withMintScript(b: MeshTxBuilder, ctx: TxContext) {
  const r = ctx.refScript;
  return r
    ? b.mintTxInReference(r.txHash, r.outputIndex, r.scriptSize, ctx.script.hash)
    : b.mintingScript(ctx.script.cbor);
}

function withWithdrawScript(b: MeshTxBuilder, ctx: TxContext) {
  const r = ctx.refScript;
  return r
    ? b.withdrawalTxInReference(r.txHash, r.outputIndex, r.scriptSize, ctx.script.hash)
    : b.withdrawalScript(ctx.script.cbor);
}

function pickCollateral(w: WalletCtx): UTxO {
  if (w.collateral) return w.collateral;
  const c = w.utxos.find(
    (u) => u.output.amount.length === 1 && lovelaceOf(u.output.amount) >= 5_000_000,
  );
  if (!c)
    throw new Error(
      `Ví ${w.address.slice(0, 20)}… (${w.utxos.length} UTxO) cần 1 UTxO chỉ chứa ADA (>= 5 ADA) làm collateral — ` +
        (w.utxos.length === 0 ? "ví đang trống, hãy nạp tADA (npm run cli -- fund)." : "chạy: npm run cli -- collateral <ví>"),
    );
  return c;
}

function addSpend(b: MeshTxBuilder, ctx: TxContext, u: UTxO, redeemer: object) {
  b.spendingPlutusScriptV3().txIn(
    u.input.txHash,
    u.input.outputIndex,
    u.output.amount,
    u.output.address,
  );
  withSpendScript(b, ctx);
  b.txInInlineDatumPresent().txInRedeemerValue(redeemer as any, "JSON");
}

function addMint(b: MeshTxBuilder, ctx: TxContext, qty: number, name: string, redeemer: object) {
  b.mintPlutusScriptV3().mint(String(qty), ctx.script.hash, name);
  withMintScript(b, ctx);
  b.mintRedeemerValue(redeemer as any, "JSON");
}

async function finish(b: MeshTxBuilder, w: WalletCtx): Promise<BuiltTx> {
  const col = pickCollateral(w);
  b.txInCollateral(col.input.txHash, col.input.outputIndex, col.output.amount, col.output.address)
    .changeAddress(w.address)
    .selectUtxosFrom(w.utxos);
  const unsignedTx = await b.complete();
  const ex = b.getTotalExecutionUnits();
  return {
    unsignedTx,
    fee: b.getActualFee(),
    exUnits: { mem: ex.memUnits, steps: ex.stepUnits },
    sizeBytes: unsignedTx.length / 2,
  };
}

// ===================================================================== Queries

export async function fetchScriptUtxos(ctx: TxContext): Promise<UTxO[]> {
  return ctx.fetcher.fetchAddressUTxOs(ctx.script.address);
}

export function decodeVault(u: UTxO, policy: string): VaultUtxo | null {
  if (!u.output.plutusData) return null;
  const parsed = parseDatum(deserializeDatum(u.output.plutusData));
  if (!parsed || parsed.kind !== "vault") return null;
  // Chỉ tin vault có đúng Reference NFT khớp member_id (lọc vault giả).
  const unit = policy + refNameHex(parsed.state.memberId);
  if (!u.output.amount.some((a) => a.unit === unit && a.quantity === "1")) return null;
  return { utxo: u, state: parsed.state, lovelace: lovelaceOf(u.output.amount) };
}

export async function fetchVaults(ctx: TxContext): Promise<VaultUtxo[]> {
  const utxos = await fetchScriptUtxos(ctx);
  return utxos
    .map((u) => decodeVault(u, ctx.script.hash))
    .filter((v): v is VaultUtxo => v !== null)
    .sort((a, b) => a.state.memberId - b.state.memberId);
}

export async function fetchCounter(ctx: TxContext) {
  const unit = ctx.script.hash + COUNTER_NAME_HEX;
  const utxos = await fetchScriptUtxos(ctx);
  const u = utxos.find((x) => x.output.amount.some((a) => a.unit === unit));
  if (!u?.output.plutusData) throw new Error("Không tìm thấy Counter UTxO — đã chạy init chưa?");
  const parsed = parseDatum(deserializeDatum(u.output.plutusData));
  if (parsed?.kind !== "counter") throw new Error("Counter datum không hợp lệ");
  return { utxo: u, nextId: parsed.nextId };
}

// ===================================================================== Setup txs

/** One-shot: tiêu seed, đúc counter token, khóa vào script với next_id = 1. */
export async function buildInitTx(ctx: TxContext, w: WalletCtx): Promise<BuiltTx> {
  const { seedTxHash, seedIndex } = ctx.script.params;
  const seed = w.utxos.find(
    (u) => u.input.txHash === seedTxHash && u.input.outputIndex === seedIndex,
  );
  if (!seed) throw new Error("Seed UTxO không còn trong ví");
  const b = newBuilder(ctx);
  b.txIn(seed.input.txHash, seed.input.outputIndex, seed.output.amount, seed.output.address);
  b.mintPlutusScriptV3().mint("1", ctx.script.hash, COUNTER_NAME_HEX);
  b.mintingScript(ctx.script.cbor).mintRedeemerValue(MintR.InitCounter as any, "JSON");
  b.txOut(ctx.script.address, [ada(2_000_000), { unit: ctx.script.hash + COUNTER_NAME_HEX, quantity: "1" }])
    .txOutInlineDatumValue(counterDatum(1) as any, "JSON");
  return finish(b, w);
}

/**
 * Đăng reference script lên chính địa chỉ script, KHÔNG datum → không ai tiêu
 * được (spend bắt buộc có datum) → reference script tồn tại vĩnh viễn.
 */
export async function buildDeployRefScriptTx(ctx: TxContext, w: WalletCtx): Promise<BuiltTx> {
  const b = newBuilder(ctx);
  b.txOut(ctx.script.address, []).txOutReferenceScript(ctx.script.cbor, "V3");
  b.changeAddress(w.address).selectUtxosFrom(w.utxos);
  const unsignedTx = await b.complete();
  return { unsignedTx, fee: b.getActualFee(), exUnits: { mem: 0n, steps: 0n }, sizeBytes: unsignedTx.length / 2 };
}

/** Đăng ký stake credential của script (bắt buộc cho withdraw-zero). */
export async function buildRegisterStakeTx(ctx: TxContext, w: WalletCtx): Promise<BuiltTx> {
  const b = newBuilder(ctx);
  b.registerStakeCertificate(ctx.script.rewardAddress)
    .certificateScript(ctx.script.cbor, "V3")
    .certificateRedeemerValue(VoidR as any, "JSON");
  return finish(b, w);
}

// ===================================================================== Business txs

export async function buildSubscribeTx(
  ctx: TxContext,
  w: WalletCtx,
  opts: { depositLovelace: number; nowMs?: number },
): Promise<BuiltTx & { memberId: number }> {
  const { script } = ctx;
  const counter = await fetchCounter(ctx);
  const id = counter.nextId;
  const v = validity(opts.nowMs ?? (await chainNow(ctx.fetcher)));
  const refUnit = script.hash + refNameHex(id);
  const userUnit = script.hash + userNameHex(id);

  const b = newBuilder(ctx);
  addSpend(b, ctx, counter.utxo, SpendR.TopUp); // redeemer bất kỳ — logic nằm ở mint
  addMint(b, ctx, 1, refNameHex(id), MintR.Subscribe);
  addMint(b, ctx, 1, userNameHex(id), MintR.Subscribe);
  // Counter: giữ nguyên value, tăng next_id
  b.txOut(script.address, counter.utxo.output.amount).txOutInlineDatumValue(
    counterDatum(id + 1) as any,
    "JSON",
  );
  // Vault: ngân sách trả trước + Reference NFT + datum CIP-68
  b.txOut(script.address, [ada(opts.depositLovelace), { unit: refUnit, quantity: "1" }])
    .txOutInlineDatumValue(
      vaultDatum({ memberId: id, periodsPaid: 1, nextCharge: v.loMs + script.params.periodMs }) as any,
      "JSON",
    );
  // Phí kỳ 1
  b.txOut(script.params.providerAddress, [ada(feeForPeriod(1, script.params.baseFee))]);
  // User NFT về ví người đăng ký
  b.txOut(w.address, [ada(1_500_000), { unit: userUnit, quantity: "1" }]);
  b.invalidBefore(v.lowerSlot).invalidHereafter(v.upperSlot);
  return { ...(await finish(b, w)), memberId: id };
}

export async function buildTopUpTx(
  ctx: TxContext,
  w: WalletCtx,
  vault: VaultUtxo,
  addLovelace: number,
): Promise<BuiltTx> {
  if (addLovelace <= 0) throw new Error("Số tiền nạp phải > 0");
  const b = newBuilder(ctx);
  addSpend(b, ctx, vault.utxo, SpendR.TopUp);
  const amount = vault.utxo.output.amount.map((a) =>
    a.unit === "lovelace" ? ada(Number(a.quantity) + addLovelace) : a,
  );
  // Giữ nguyên datum byte-by-byte (validator so sánh bằng nhau).
  b.txOut(ctx.script.address, amount).txOutInlineDatumValue(vault.utxo.output.plutusData!, "CBOR");
  return finish(b, w);
}

/** Bước chuyển trạng thái khi thu phí — dùng chung single & batch. */
function chargeOutput(ctx: TxContext, v: VaultUtxo, hiMs: number) {
  const k = v.state.periodsPaid + 1;
  const fee = feeForPeriod(k, ctx.script.params.baseFee);
  const datum = vaultDatum({
    memberId: v.state.memberId,
    periodsPaid: k,
    nextCharge: hiMs + ctx.script.params.periodMs,
  });
  const refUnit = ctx.script.hash + refNameHex(v.state.memberId);
  return { fee, datum, amount: [ada(v.lovelace - fee), { unit: refUnit, quantity: "1" }] };
}

/** Provider thu phí 1 vault. `w` phải là ví Provider. */
export async function buildChargeTx(
  ctx: TxContext,
  w: WalletCtx,
  vault: VaultUtxo,
  nowMs?: number,
): Promise<BuiltTx & { fee: bigint; charged: number }> {
  const v = validity(nowMs ?? (await chainNow(ctx.fetcher)), vault.state.nextCharge);
  const out = chargeOutput(ctx, vault, v.hiMs);
  const b = newBuilder(ctx);
  addSpend(b, ctx, vault.utxo, SpendR.Charge);
  b.txOut(ctx.script.address, out.amount).txOutInlineDatumValue(out.datum as any, "JSON");
  b.txOut(ctx.script.params.providerAddress, [ada(out.fee)]);
  b.requiredSignerHash(ctx.script.providerPkh);
  b.invalidBefore(v.lowerSlot).invalidHereafter(v.upperSlot);
  return { ...(await finish(b, w)), charged: out.fee };
}

/** Thứ tự ledger của TxIn: (txHash bytes, index) tăng dần. */
export const ledgerOrder = (a: UTxO, b: UTxO) =>
  a.input.txHash === b.input.txHash
    ? a.input.outputIndex - b.input.outputIndex
    : a.input.txHash < b.input.txHash
      ? -1
      : 1;

/**
 * Batch Collect bằng withdraw-zero: N vault input chỉ chạy logic nặng 1 lần ở
 * handler `withdraw`; mỗi `spend` chỉ kiểm tra có withdrawal.
 * Quy ước output: [vault_1 .. vault_n (theo thứ tự ledger), payout Provider, change].
 */
export async function buildBatchCollectTx(
  ctx: TxContext,
  w: WalletCtx,
  vaults: VaultUtxo[],
  nowMs?: number,
): Promise<BuiltTx & { charged: number; count: number }> {
  nowMs ??= await chainNow(ctx.fetcher);
  if (vaults.length === 0) throw new Error("Không có vault nào để thu");
  const sorted = [...vaults].sort((a, b) => ledgerOrder(a.utxo, b.utxo));
  const latestDue = Math.max(...sorted.map((v) => v.state.nextCharge));
  const v = validity(nowMs, latestDue);
  const b = newBuilder(ctx);
  let total = 0;
  for (const vault of sorted) addSpend(b, ctx, vault.utxo, SpendR.BatchCharge);
  for (const vault of sorted) {
    const out = chargeOutput(ctx, vault, v.hiMs);
    total += out.fee;
    b.txOut(ctx.script.address, out.amount).txOutInlineDatumValue(out.datum as any, "JSON");
  }
  b.txOut(ctx.script.params.providerAddress, [ada(total)]);
  b.withdrawalPlutusScriptV3().withdrawal(ctx.script.rewardAddress, "0");
  withWithdrawScript(b, ctx);
  b.withdrawalRedeemerValue(VoidR as any, "JSON");
  b.requiredSignerHash(ctx.script.providerPkh);
  b.invalidBefore(v.lowerSlot).invalidHereafter(v.upperSlot);
  return { ...(await finish(b, w)), charged: total, count: sorted.length };
}

/** Người giữ User NFT hủy gói: đốt cặp thẻ, rút toàn bộ ADA về ví. */
export async function buildCancelTx(
  ctx: TxContext,
  w: WalletCtx,
  vault: VaultUtxo,
): Promise<BuiltTx> {
  const id = vault.state.memberId;
  const userUnit = ctx.script.hash + userNameHex(id);
  const holder = w.utxos.find((u) => u.output.amount.some((a) => a.unit === userUnit));
  if (!holder) throw new Error(`Ví không giữ User NFT (222) của Member #${id}`);
  const b = newBuilder(ctx);
  addSpend(b, ctx, vault.utxo, SpendR.Cancel);
  b.txIn(holder.input.txHash, holder.input.outputIndex, holder.output.amount, holder.output.address);
  addMint(b, ctx, -1, refNameHex(id), MintR.Burn);
  addMint(b, ctx, -1, userNameHex(id), MintR.Burn);
  return finish(b, w);
}
