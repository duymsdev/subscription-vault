/**
 * Mini-ledger trong bộ nhớ để chạy tx builder thật + script thật (Scalus
 * evaluator của Mesh) mà không cần Preprod. Không kiểm chữ ký/phí — mục tiêu là
 * kiểm tra off-chain dựng tx đúng như validator yêu cầu.
 */
import { DEFAULT_PROTOCOL_PARAMETERS, DEFAULT_V1_COST_MODEL_LIST, DEFAULT_V2_COST_MODEL_LIST, DEFAULT_V3_COST_MODEL_LIST, type IFetcher, type UTxO } from "@meshsdk/common";
import { Serialization, deserializeTx, fromTxUnspentOutput, resolveTxHash } from "@meshsdk/core-cst";

export class Emulator implements Partial<IFetcher> {
  network = "preprod" as const;
  utxos = new Map<string, UTxO>();
  private n = 0;
  readonly withdrawals = new Set<string>();

  key = (h: string, i: number) => `${h}#${i}`;

  /** Nạp UTxO "genesis" cho 1 địa chỉ. */
  fund(address: string, lovelace: number): UTxO {
    const txHash = (++this.n).toString(16).padStart(64, "0");
    const u: UTxO = {
      input: { txHash, outputIndex: 0 },
      output: { address, amount: [{ unit: "lovelace", quantity: String(lovelace) }] },
    };
    this.utxos.set(this.key(txHash, 0), u);
    return u;
  }

  /** Áp tx: xóa input, thêm output (giả lập ledger sau khi submit). */
  apply(txHex: string): string {
    const tx = deserializeTx(txHex);
    const hash = resolveTxHash(txHex);
    for (const i of tx.body().inputs().values()) {
      const k = this.key(i.transactionId(), Number(i.index()));
      if (!this.utxos.has(k)) throw new Error(`input không tồn tại/đã tiêu: ${k}`);
      this.utxos.delete(k);
    }
    tx.body().outputs().forEach((o, idx) => {
      const input = new Serialization.TransactionInput(hash as any, BigInt(idx));
      const u = fromTxUnspentOutput(new Serialization.TransactionUnspentOutput(input, o));
      this.utxos.set(this.key(hash, idx), u);
    });
    return hash;
  }

  utxosAt = (address: string) => [...this.utxos.values()].filter((u) => u.output.address === address);

  // ------------- IFetcher (phần Mesh cần)
  async fetchAddressUTxOs(address: string) {
    return this.utxosAt(address);
  }
  async fetchUTxOs(hash: string, index?: number) {
    return [...this.utxos.values()].filter(
      (u) => u.input.txHash === hash && (index === undefined || u.input.outputIndex === index),
    );
  }
  async fetchProtocolParameters() {
    return DEFAULT_PROTOCOL_PARAMETERS;
  }
  async fetchCostModels() {
    return [DEFAULT_V1_COST_MODEL_LIST, DEFAULT_V2_COST_MODEL_LIST, DEFAULT_V3_COST_MODEL_LIST];
  }
}
