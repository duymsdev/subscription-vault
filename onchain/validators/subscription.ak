//// Web3 Subscription Vault — một multi-validator Plutus V3 duy nhất.
////
//// Cùng một script hash đóng 4 vai trò:
////   - mint     : policy của counter token và cặp thẻ CIP-68 (100)/(222)
////   - spend    : địa chỉ khóa Counter UTxO và các Vault UTxO
////   - withdraw : "withdraw-zero" cho Batch Collect (chạy 1 lần / tx)
////   - publish  : cho phép đăng ký stake credential của script (cần cho withdraw)
////
//// Lợi ích: policy id == script hash == stake credential → không cần truyền
//// hash chéo giữa nhiều validator, giảm tham số và rủi ro cấu hình sai.

use aiken/builtin
use aiken/collection/pairs
use cardano/address.{Address, Credential, Script}
use cardano/assets.{PolicyId}
use cardano/certificate.{Certificate, RegisterCredential}
use cardano/transaction.{OutputReference, Transaction}
use subscription/logic
use subscription/types.{
  BatchCharge, Burn, Cancel, Charge, InitCounter, MintRedeemer, SpendRedeemer,
  Subscribe, TopUp,
}
use subscription/utils.{vault_state_of}

validator subscription_vault(
  // UTxO "hạt giống" để counter token là one-shot (duy nhất).
  seed: OutputReference,
  // 3 tham số chuẩn của đề bài:
  provider: Address,
  period: Int,
  base_fee: Int,
) {
  mint(redeemer: MintRedeemer, policy_id: PolicyId, self: Transaction) {
    when redeemer is {
      InitCounter -> logic.validate_init(seed, policy_id, self)
      Subscribe ->
        logic.validate_subscribe(policy_id, provider, period, base_fee, self)
      Burn -> logic.validate_burn(policy_id, self)
    }
  }

  // Datum nhận dạng `Data` thô thay vì `SubDatum`: tránh cast toàn bộ metadata
  // CIP-68 ở MỖI vault input (đặc biệt quan trọng cho Batch — N lần spend).
  spend(
    datum: Option<Data>,
    redeemer: SpendRedeemer,
    own_ref: OutputReference,
    self: Transaction,
  ) {
    expect Some(raw) = datum
    expect Some(own_input) = transaction.find_input(self.inputs, own_ref)
    expect Script(own_hash) = own_input.output.address.payment_credential
    // Constr 1 = Counter, Constr 0 = Vault (xem types.SubDatum)
    if builtin.unconstr_index(raw) == 1 {
      logic.validate_counter_spend(own_hash, self)
    } else {
      when redeemer is {
        // O(1) theo vault: toàn bộ kiểm tra nằm ở handler withdraw (chạy 1 lần).
        BatchCharge -> pairs.has_key(self.withdrawals, Script(own_hash))
        TopUp ->
          logic.validate_topup(
            own_hash,
            own_input.output,
            vault_state_of(raw),
            self.outputs,
          )
        Charge ->
          logic.validate_single_charge(
            own_hash,
            provider,
            period,
            base_fee,
            own_input.output,
            vault_state_of(raw),
            self,
          )
        Cancel -> logic.validate_cancel(own_hash, vault_state_of(raw), self)
      }
    }
  }

  withdraw(_redeemer: Data, account: Credential, self: Transaction) {
    expect Script(own_hash) = account
    logic.validate_batch(own_hash, provider, period, base_fee, self)
  }

  publish(_redeemer: Data, certificate: Certificate, _self: Transaction) {
    // Chỉ cho đăng ký; cấm hủy đăng ký/ủy quyền để Batch Collect luôn dùng được.
    when certificate is {
      RegisterCredential { .. } -> True
      _ -> False
    }
  }

  else(_) {
    fail
  }
}
