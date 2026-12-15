//// Logic kiểm tra cho từng hành động. Validator chỉ "điều phối" (dispatch)
//// sang các hàm ở đây → dễ unit-test, dễ đọc.

use aiken/collection/dict
use aiken/collection/list
use aiken/collection/pairs
use aiken/primitive/bytearray
use cardano/address.{Address, Script}
use cardano/assets.{PolicyId}
use cardano/transaction.{
  InlineDatum, Input, Output, OutputReference, Transaction,
}
use subscription/types.{Counter, MintRedeemer, SubDatum, Subscribe, VaultState}
use subscription/utils.{
  counter_name, fee_for_period, label_ref, label_user, only_token, paid_to,
  ref_name, signed_by, tight_bounds, user_name, vault_datum, vault_state_of,
}

// =================================================================== MINT

/// One-shot: tiêu `seed` → counter token chỉ có thể tồn tại đúng 1 cái.
pub fn validate_init(seed: OutputReference, policy: PolicyId, tx: Transaction) {
  let counter_datum: Data = Counter { next_id: 1 }
  expect Some(out) = list.find(
    tx.outputs,
    fn(o) { assets.quantity_of(o.value, policy, counter_name) == 1 },
  )
  and {
    list.any(tx.inputs, fn(i) { i.output_reference == seed }),
    dict.to_pairs(assets.tokens(tx.mint, policy)) == [Pair(counter_name, 1)],
    out.address == address.from_script(policy),
    only_token(out.value, policy, counter_name),
    out.datum == InlineDatum(counter_datum),
  }
}

/// Đăng ký mới.
pub fn validate_subscribe(
  policy: PolicyId,
  provider: Address,
  period: Int,
  base_fee: Int,
  tx: Transaction,
) {
  let (lo, _hi) = tight_bounds(tx.validity_range)

  // 1. Counter input: xác thực bằng counter token (duy nhất nhờ one-shot).
  expect Some(counter_in) = list.find(
    tx.inputs,
    fn(i) { assets.quantity_of(i.output.value, policy, counter_name) == 1 },
  )
  expect InlineDatum(raw_counter) = counter_in.output.datum
  expect Counter { next_id }: SubDatum = raw_counter
  let rname = ref_name(next_id)
  let uname = user_name(next_id)

  // 2. Counter output: giữ nguyên value + address, chỉ tăng next_id.
  let next_counter: Data = Counter { next_id: next_id + 1 }
  expect Some(counter_out) = list.find(
    tx.outputs,
    fn(o) { assets.quantity_of(o.value, policy, counter_name) == 1 },
  )

  // 3. Vault output: chứa Reference NFT + ADA trả trước, datum chuẩn.
  //    next_charge = lower_bound + period: lower_bound <= thời điểm thật,
  //    nên người đăng ký KHÔNG thể đẩy hạn thu phí ra xa (chỉ có thể kéo gần lại).
  let initial: Data = vault_datum(next_id, 1, lo + period)
  expect Some(vault_out) = list.find(
    tx.outputs,
    fn(o) { assets.quantity_of(o.value, policy, rname) == 1 },
  )

  and {
    // Đúc đúng 1 cặp (100) + (222). Dict đã sort: 000643b0.. < 000de140..
    dict.to_pairs(assets.tokens(tx.mint, policy)) == [
      Pair(rname, 1), Pair(uname, 1),
    ],
    counter_out.address == counter_in.output.address,
    counter_out.value == counter_in.output.value,
    counter_out.datum == InlineDatum(next_counter),
    counter_out.reference_script == None,
    vault_out.address == address.from_script(policy),
    only_token(vault_out.value, policy, rname),
    vault_out.datum == InlineDatum(initial),
    vault_out.reference_script == None,
    // Phí kỳ 1 trả thẳng cho Provider.
    paid_to(tx.outputs, provider) >= fee_for_period(base_fee, 1),
  }
}

/// Chỉ cho phép đốt theo CẶP (100)+(222) cùng số thứ tự, mỗi token đúng -1.
/// Không thể đốt lẻ thẻ 222 (làm vault mồ côi) hay đốt counter token.
pub fn validate_burn(policy: PolicyId, tx: Transaction) {
  let burned = dict.to_pairs(assets.tokens(tx.mint, policy))
  // Dict sort theo tên → toàn bộ (100) đứng trước toàn bộ (222).
  let (refs, users) = list.partition(
    burned,
    fn(Pair(name, _)) { bytearray.take(name, 4) == label_ref },
  )
  let body = fn(Pair(name, _)) { bytearray.drop(name, 4) }
  and {
    burned != [],
    list.all(burned, fn(Pair(_, qty)) { qty == -1 }),
    list.all(users, fn(Pair(name, _)) { bytearray.take(name, 4) == label_user }),
    list.map(refs, body) == list.map(users, body),
  }
}

// =================================================================== SPEND

/// Counter chỉ được tiêu khi chính policy này đang chạy với redeemer Subscribe
/// (nơi kiểm tra đầy đủ việc tăng next_id).
pub fn validate_counter_spend(own_hash: PolicyId, tx: Transaction) {
  expect Some(raw) = pairs.get_first(tx.redeemers, transaction.Mint(own_hash))
  expect r: MintRedeemer = raw
  r == Subscribe
}

/// TopUp: ai cũng làm được. Giữ nguyên address, datum, Reference NFT; tăng ADA.
pub fn validate_topup(
  own_hash: PolicyId,
  own_in: Output,
  state: VaultState,
  outputs: List<Output>,
) {
  let rname = ref_name(state.member_id)
  expect Some(out) = list.find(
    outputs,
    fn(o) { assets.quantity_of(o.value, own_hash, rname) == 1 },
  )
  and {
    // Chặn "vault giả" (datum chép từ vault thật nhưng không có NFT) dùng chung output.
    assets.quantity_of(own_in.value, own_hash, rname) == 1,
    out.address == own_in.address,
    out.datum == own_in.datum,
    only_token(out.value, own_hash, rname),
    out.reference_script == None,
    assets.lovelace_of(out.value) > assets.lovelace_of(own_in.value),
  }
}

/// Cancel: phải đốt đúng cặp thẻ của CHÍNH vault này. Đốt được (222) nghĩa là
/// tx đang tiêu UTxO chứa (222) → chứng minh quyền sở hữu, không cần chữ ký.
pub fn validate_cancel(own_hash: PolicyId, state: VaultState, tx: Transaction) {
  and {
    assets.quantity_of(tx.mint, own_hash, ref_name(state.member_id)) == -1,
    assets.quantity_of(tx.mint, own_hash, user_name(state.member_id)) == -1,
  }
}

/// Kiểm tra 1 bước chuyển trạng thái khi thu phí; trả về phí đã thu.
/// Dùng chung cho Charge đơn lẻ và Batch Collect.
///
/// - Không thu sớm: `lo >= next_charge` (lo <= thời điểm thật).
/// - Đúng 1 kỳ, không truy thu: periods_paid + 1, phí theo hạng của kỳ đó.
/// - Hạn mới = hi + period (hi >= thời điểm thật) → Provider không thể
///   kéo hạn kế tiếp về sớm hơn "thời điểm thu thực tế + 10 phút".
pub fn validate_charge_step(
  policy: PolicyId,
  base_fee: Int,
  period: Int,
  lo: Int,
  hi: Int,
  vault_in: Output,
  vault_out: Output,
) -> Int {
  expect InlineDatum(raw) = vault_in.datum
  let VaultState { member_id, periods_paid, next_charge } = vault_state_of(raw)
  let k = periods_paid + 1
  let fee = fee_for_period(base_fee, k)
  let rname = ref_name(member_id)
  let expected: Data = vault_datum(member_id, k, hi + period)
  expect and {
      lo >= next_charge,
      assets.quantity_of(vault_in.value, policy, rname) == 1,
      vault_out.address == vault_in.address,
      only_token(vault_out.value, policy, rname),
      assets.lovelace_of(vault_out.value) == assets.lovelace_of(vault_in.value) - fee,
      vault_out.datum == InlineDatum(expected),
      vault_out.reference_script == None,
    }
  fee
}

fn is_own(input: Input, own_hash: PolicyId) -> Bool {
  input.output.address.payment_credential == Script(own_hash)
}

/// Charge đơn lẻ: chỉ đúng 1 script input trong tx → loại bỏ hoàn toàn
/// Double Satisfaction (không thể dùng chung 1 output trả Provider cho 2 vault).
pub fn validate_single_charge(
  own_hash: PolicyId,
  provider: Address,
  period: Int,
  base_fee: Int,
  own_in: Output,
  state: VaultState,
  tx: Transaction,
) {
  let (lo, hi) = tight_bounds(tx.validity_range)
  let rname = ref_name(state.member_id)
  expect [_] = list.filter(tx.inputs, fn(i) { is_own(i, own_hash) })
  expect Some(out) = list.find(
    tx.outputs,
    fn(o) { assets.quantity_of(o.value, own_hash, rname) == 1 },
  )
  let fee = validate_charge_step(
    own_hash,
    base_fee,
    period,
    lo,
    hi,
    own_in,
    out,
  )
  and {
    signed_by(provider, tx.extra_signatories),
    paid_to(tx.outputs, provider) >= fee,
  }
}

// ================================================================ WITHDRAW

/// Batch Collect (withdraw-zero trick): chạy MỘT lần cho cả tx.
///
/// Quy ước sắp xếp (off-chain phải tuân theo) để duyệt 1 lượt O(n):
///   outputs[i]  = output nối tiếp của script input thứ i (theo thứ tự ledger)
///   outputs[n]  = output trả Provider, lovelace >= tổng phí
/// Mỗi script input được kiểm tra đúng 1 lần, mỗi output được "tiêu thụ" đúng
/// 1 lần → không thể Double Satisfaction.
pub fn validate_batch(
  own_hash: PolicyId,
  provider: Address,
  period: Int,
  base_fee: Int,
  tx: Transaction,
) {
  let (lo, hi) = tight_bounds(tx.validity_range)
  let (count, total, rest) = list.foldl(
    tx.inputs,
    (0, 0, tx.outputs),
    fn(i, (n, acc, outs)) {
      if is_own(i, own_hash) {
        expect [out, ..remaining] = outs
        let fee = validate_charge_step(
          own_hash,
          base_fee,
          period,
          lo,
          hi,
          i.output,
          out,
        )
        (n + 1, acc + fee, remaining)
      } else {
        (n, acc, outs)
      }
    },
  )
  expect [payout, ..] = rest
  and {
    count > 0,
    signed_by(provider, tx.extra_signatories),
    payout.address == provider,
    assets.lovelace_of(payout.value) >= total,
  }
}
