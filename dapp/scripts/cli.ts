/**
 * CLI chạy trên Preprod để setup protocol và tạo đủ các TxHash nộp bài.
 *
 *   npm run cli -- wallets                       # sinh 3 mnemonic mới (provider, user1, user2)
 *   npm run cli -- fund                          # provider chia tADA cho user1/user2 + tạo UTxO seed/collateral
 *   npm run cli -- setup                         # init counter + deploy ref script + register stake
 *   npm run cli -- subscribe user1 50            # đăng ký, nạp 50 ADA ngân sách
 *   npm run cli -- subscribe-many provider 10 40 # 10 gói liên tiếp cho lô Batch lớn
 *   npm run cli -- topup user2 1 20              # user2 nạp hộ 20 ADA cho Member #1
 *   npm run cli -- charge 1                      # provider thu phí Member #1
 *   npm run cli -- batch 2,3,4                   # provider batch collect
 *   npm run cli -- cancel user1 1                # user1 hủy Member #1
 *   npm run cli -- status                        # liệt kê vault + trạng thái
 *
 * Biến môi trường (.env.local): BLOCKFROST_PROJECT_ID, PROVIDER_MNEMONIC,
 * USER1_MNEMONIC, USER2_MNEMONIC.
 */
import { config } from "dotenv";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { BlockfrostProvider, MeshWallet } from "@meshsdk/core";
import { buildVaultScript } from "../src/lib/vault/script";
import {
  buildBatchCollectTx,
  buildCancelTx,
  buildChargeTx,
  buildDeployRefScriptTx,
  buildInitTx,
  buildRegisterStakeTx,
  buildSubscribeTx,
  buildTopUpTx,
  fetchVaults,
  type BuiltTx,
  type TxContext,
  type WalletCtx,
} from "../src/lib/vault/tx";
import { classify, minUtxo, tierOf } from "../src/lib/vault/protocol";
import type { Deployment } from "../src/lib/vault/deployment";

config({ path: fileURLToPath(new URL("../.env.local", import.meta.url)) });

const DEPLOYMENT_FILE = fileURLToPath(new URL("../src/config/deployment.json", import.meta.url));
const TXLOG_FILE = fileURLToPath(new URL("../../docs/txlog.preprod.jsonl", import.meta.url));

const bf = new BlockfrostProvider(must("BLOCKFROST_PROJECT_ID"));

function must(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Thiếu biến môi trường ${name} (xem .env.example)`);
  return v;
}

async function loadWallet(name: string) {
  const words = must(`${name.toUpperCase()}_MNEMONIC`).trim().split(/\s+/);
  const w = new MeshWallet({ networkId: 0, fetcher: bf, submitter: bf, key: { type: "mnemonic", words } });
  await w.init();
  return w;
}

async function walletCtx(w: MeshWallet): Promise<WalletCtx> {
  return { address: await w.getChangeAddress(), utxos: await w.getUtxos() };
}

function loadDeployment(): Deployment {
  if (!existsSync(DEPLOYMENT_FILE)) throw new Error("Chưa setup — chạy `npm run cli -- setup`");
  return JSON.parse(readFileSync(DEPLOYMENT_FILE, "utf8"));
}

function ctxFrom(d: Deployment): TxContext {
  const script = buildVaultScript({ seedTxHash: d.seedTxHash, seedIndex: d.seedIndex, providerAddress: d.providerAddress });
  if (script.hash !== d.scriptHash) throw new Error("plutus.json đã thay đổi so với lúc deploy (script hash lệch)");
  return { script, fetcher: bf, refScript: d.refScript };
}

/** Ký, submit, chờ confirm, ghi log Fee/ExUnits cho README. */
async function send(label: string, w: MeshWallet, t: BuiltTx, extra: Record<string, unknown> = {}) {
  const signed = await w.signTx(t.unsignedTx);
  const hash = await w.submitTx(signed);
  console.log(`⏳ ${label}: ${hash}`);
  await new Promise<void>((resolve) => bf.onTxConfirmed(hash, resolve, 100));
  // Blockfrost cập nhật danh sách UTxO theo địa chỉ chậm hơn vài giây so với lúc tx vào block.
  // Đợi thêm để lệnh tiếp theo không đọc phải UTxO đã bị tiêu (lỗi BadInputsUTxO).
  await new Promise((r) => setTimeout(r, 20_000));
  const row = {
    label,
    txHash: hash,
    feeLovelace: Number(t.fee),
    mem: Number(t.exUnits.mem),
    steps: Number(t.exUnits.steps),
    sizeBytes: t.sizeBytes,
    at: new Date().toISOString(),
    ...extra,
  };
  appendFileSync(TXLOG_FILE, JSON.stringify(row) + "\n");
  console.log(`✅ confirmed — https://preprod.cexplorer.io/tx/${hash}`);
  console.table([row]);
  return hash;
}

const commands: Record<string, (...args: string[]) => Promise<void>> = {
  async wallets() {
    for (const n of ["PROVIDER", "USER1", "USER2"]) {
      const words = MeshWallet.brew() as string[];
      const w = new MeshWallet({ networkId: 0, key: { type: "mnemonic", words } });
      await w.init();
      console.log(`${n}_MNEMONIC="${words.join(" ")}"   # ${await w.getChangeAddress()}`);
    }
    console.log("\n→ Dán vào .env.local, rồi xin tADA ở https://docs.cardano.org/cardano-testnets/tools/faucet");
  },

  /** Xem số dư & UTxO của 3 ví CLI (kiểm tra collateral). */
  async balances() {
    for (const n of ["provider", "user1", "user2"]) {
      const w = await loadWallet(n);
      const utxos = await w.getUtxos();
      const pure = utxos.filter((u) => u.output.amount.length === 1).map((u) => Number(u.output.amount[0].quantity) / 1e6);
      const total = utxos.reduce((s, u) => s + Number(u.output.amount.find((a) => a.unit === "lovelace")?.quantity ?? 0), 0) / 1e6;
      console.log(`${n.padEnd(8)} ${await w.getChangeAddress()}\n         tổng ${total} ADA | ${utxos.length} UTxO | UTxO chỉ-ADA: [${pure.join(", ")}] ${pure.some((x) => x >= 5) ? "✅ có collateral" : "❌ thiếu collateral"}`);
    }
  },

  /** Ví tự gửi cho chính nó 1 UTxO 10 ADA để làm collateral. */
  async collateral(who = "user1") {
    const w = await loadWallet(who);
    const me = await w.getChangeAddress();
    const { MeshTxBuilder } = await import("@meshsdk/core");
    const b = new MeshTxBuilder({ fetcher: bf, network: "preprod" });
    b.txOut(me, [{ unit: "lovelace", quantity: "10000000" }]).changeAddress(me).selectUtxosFrom((await walletCtx(w)).utxos);
    const unsignedTx = await b.complete();
    await send(`collateral ${who}`, w, { unsignedTx, fee: b.getActualFee(), exUnits: { mem: 0n, steps: 0n }, sizeBytes: unsignedTx.length / 2 });
  },

  /** Provider (đã nhận tADA từ faucet) chia tiền: UTxO seed/collateral cho mình + cấp vốn cho user1, user2. */
  async fund(userAda = "300") {
    const pw = await loadWallet("provider");
    const me = await pw.getChangeAddress();
    const users = await Promise.all(["user1", "user2"].map(async (n) => (await loadWallet(n)).getChangeAddress()));
    const { MeshTxBuilder } = await import("@meshsdk/core");
    const b = new MeshTxBuilder({ fetcher: bf, network: "preprod" });
    const lovelace = (a: number) => [{ unit: "lovelace", quantity: String(a * 1_000_000) }];
    b.txOut(me, lovelace(50)).txOut(me, lovelace(10)); // seed (>=20 ADA) + collateral
    for (const u of users) b.txOut(u, lovelace(Number(userAda))).txOut(u, lovelace(10)); // vốn + collateral
    const w = await walletCtx(pw);
    b.changeAddress(me).selectUtxosFrom(w.utxos);
    const unsignedTx = await b.complete();
    await send("fund", pw, { unsignedTx, fee: b.getActualFee(), exUnits: { mem: 0n, steps: 0n }, sizeBytes: unsignedTx.length / 2 });
  },

  async setup() {
    const pw = await loadWallet("provider");
    const providerAddress = await pw.getChangeAddress();
    const w0 = await walletCtx(pw);
    const seed = w0.utxos.find((u) => u.output.amount.length === 1 && Number(u.output.amount[0].quantity) >= 20_000_000);
    if (!seed) throw new Error("Ví provider cần 1 UTxO chỉ có ADA (>= 20 ADA) làm seed");
    const script = buildVaultScript({ seedTxHash: seed.input.txHash, seedIndex: seed.input.outputIndex, providerAddress });
    const ctx: TxContext = { script, fetcher: bf };
    console.log("script hash / policy id:", script.hash, "\nvault address:", script.address);

    await send("init-counter", pw, await buildInitTx(ctx, await walletCtx(pw)));
    const refHash = await send("deploy-ref-script", pw, await buildDeployRefScriptTx(ctx, await walletCtx(pw)));
    const d: Deployment = {
      network: "preprod",
      seedTxHash: seed.input.txHash,
      seedIndex: seed.input.outputIndex,
      providerAddress,
      scriptHash: script.hash,
      scriptAddress: script.address,
      rewardAddress: script.rewardAddress,
      refScript: { txHash: refHash, outputIndex: 0, scriptSize: String(script.cbor.length / 2) },
    };
    writeFileSync(DEPLOYMENT_FILE, JSON.stringify(d, null, 2));
    await send("register-stake", pw, await buildRegisterStakeTx({ ...ctx, refScript: d.refScript }, await walletCtx(pw)));
    console.log("deployment →", DEPLOYMENT_FILE);
  },

  async subscribe(who = "user1", depositAda = "50") {
    const ctx = ctxFrom(loadDeployment());
    const w = await loadWallet(who);
    const t = await buildSubscribeTx(ctx, await walletCtx(w), { depositLovelace: Number(depositAda) * 1e6 });
    await send(`subscribe #${t.memberId}`, w, t, { memberId: t.memberId });
  },

  /** Đăng ký liên tiếp N gói (chuẩn bị lô lớn cho Batch Collect). Tuần tự vì Counter là 1 UTxO. */
  async "subscribe-many"(who = "provider", n = "10", depositAda = "40") {
    const ctx = ctxFrom(loadDeployment());
    const w = await loadWallet(who);
    for (let i = 1; i <= Number(n); i++) {
      const t = await buildSubscribeTx(ctx, await walletCtx(w), { depositLovelace: Number(depositAda) * 1e6 });
      await send(`subscribe #${t.memberId} (${i}/${n})`, w, t, { memberId: t.memberId });
    }
  },

  async topup(who = "user2", member = "1", amountAda = "20") {
    const ctx = ctxFrom(loadDeployment());
    const v = (await fetchVaults(ctx)).find((x) => x.state.memberId === Number(member));
    if (!v) throw new Error(`Không thấy Member #${member}`);
    const w = await loadWallet(who);
    await send(`topup #${member}`, w, await buildTopUpTx(ctx, await walletCtx(w), v, Number(amountAda) * 1e6), { memberId: Number(member) });
  },

  async charge(member = "1") {
    const ctx = ctxFrom(loadDeployment());
    const v = (await fetchVaults(ctx)).find((x) => x.state.memberId === Number(member));
    if (!v) throw new Error(`Không thấy Member #${member}`);
    const lateMs = Date.now() - v.state.nextCharge;
    const pw = await loadWallet("provider");
    const t = await buildChargeTx(ctx, await walletCtx(pw), v);
    const k = v.state.periodsPaid + 1;
    await send(`charge #${member} (kỳ ${k}, ${tierOf(k)})`, pw, t, {
      memberId: Number(member),
      period: k,
      tier: tierOf(k),
      charged: t.charged,
      lateBySec: Math.round(lateMs / 1000),
    });
  },

  async batch(members = "") {
    const ctx = ctxFrom(loadDeployment());
    const ids = members ? members.split(",").map(Number) : null;
    const now = Date.now();
    const vaults = (await fetchVaults(ctx)).filter((v) =>
      ids ? ids.includes(v.state.memberId) : classify(v.state, v.lovelace, now, minUtxo()).status === "due-funded",
    );
    const pw = await loadWallet("provider");
    const t = await buildBatchCollectTx(ctx, await walletCtx(pw), vaults);
    await send(`batch ${t.count} vaults`, pw, t, { members: vaults.map((v) => v.state.memberId), charged: t.charged });
  },

  async cancel(who = "user1", member = "1") {
    const ctx = ctxFrom(loadDeployment());
    const v = (await fetchVaults(ctx)).find((x) => x.state.memberId === Number(member));
    if (!v) throw new Error(`Không thấy Member #${member}`);
    const w = await loadWallet(who);
    await send(`cancel #${member}`, w, await buildCancelTx(ctx, await walletCtx(w), v), { memberId: Number(member) });
  },

  async status() {
    const ctx = ctxFrom(loadDeployment());
    const now = Date.now();
    console.table(
      (await fetchVaults(ctx)).map((v) => ({
        member: `#${v.state.memberId}`,
        tier: tierOf(v.state.periodsPaid),
        paid: v.state.periodsPaid,
        ada: v.lovelace / 1e6,
        nextCharge: new Date(v.state.nextCharge).toLocaleString(),
        status: classify(v.state, v.lovelace, now, minUtxo()).status,
      })),
    );
  },
};

const [cmd, ...args] = process.argv.slice(2);
const fn = commands[cmd ?? ""];
if (!fn) {
  console.log("Lệnh: " + Object.keys(commands).join(" | "));
  process.exit(1);
}
fn(...args).catch((e) => {
  console.error("❌", e?.message ?? e);
  process.exit(1);
});
