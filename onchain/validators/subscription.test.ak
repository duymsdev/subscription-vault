//// Bộ kiểm thử end-to-end cho `subscription_vault`, dựng tx giả lập bằng
//// `mocktail` (sidan-lab/vodka). Mỗi kịch bản tấn công là một "Tamper" —
//// cùng một builder, chỉ đổi đúng 1 chi tiết → test fail chứng minh validator
//// chặn đúng chi tiết đó.

use aiken/cbor
use aiken/collection/list
use aiken/fuzz
use cardano/address.{Address, Script}
use cardano/assets.{PolicyId, Value}
use cardano/certificate.{RegisterCredential, UnregisterCredential}
use cardano/transaction.{
  InlineDatum, Mint, Output, OutputReference, Transaction, Withdraw, placeholder,
}
use mocktail.{
  add_redeemer, complete, invalid_before, invalid_hereafter, mint,
  mock_pub_key_address, mock_pub_key_hash, mock_script_hash, mock_tx_hash,
  mock_utxo_ref, mocktail_tx, required_signer_hash, script_withdrawal, tx_in,
  tx_in_inline_datum, tx_out, tx_out_inline_datum,
}
use subscription
use subscription/types.{
  BatchCharge, Burn, Cancel, Charge, Counter, InitCounter, MintRedeemer,
  SpendRedeemer, Subscribe, TopUp,
}
use subscription/utils.{
  counter_name, fee_for_period, int_to_ascii, ref_name, user_name, vault_datum,
}

// ============================================================ Fixtures

const period = 600_000

const base_fee = 10_000_000

const now = 1_700_000_000_000

const ada = 1_000_000

fn seed() -> OutputReference {
  mock_utxo_ref(0, 0)
}

fn policy() -> PolicyId {
  mock_script_hash(0)
}

fn script_addr() -> Address {
  address.from_script(policy())
}

fn provider_pkh() -> ByteArray {
  mock_pub_key_hash(1)
}

fn provider() -> Address {
  address.from_verification_key(provider_pkh())
}

fn user() -> Address {
  mock_pub_key_address(2, None)
}

fn attacker() -> Address {
  mock_pub_key_address(3, None)
}

fn with_token(lovelace: Int, name: ByteArray) -> Value {
  assets.from_lovelace(lovelace) |> assets.add(policy(), name, 1)
}

fn vault_value(id: Int, lovelace: Int) -> Value {
  with_token(lovelace, ref_name(id))
}

fn vdatum(id: Int, paid: Int, next: Int) -> Data {
  let d: Data = vault_datum(id, paid, next)
  d
}

fn counter_datum(n: Int) -> Data {
  let d: Data = Counter { next_id: n }
  d
}

// ---- Gọi từng handler của validator (dispatch thật, không gọi tắt logic).

fn run_mint(r: MintRedeemer, tx: Transaction) -> Bool {
  subscription.subscription_vault.mint(
    seed(),
    provider(),
    period,
    base_fee,
    r,
    policy(),
    tx,
  )
}

fn run_spend(d: Data, r: SpendRedeemer, oref: OutputReference, tx: Transaction) {
  let datum = d
  subscription.subscription_vault.spend(
    seed(),
    provider(),
    period,
    base_fee,
    Some(datum),
    r,
    oref,
    tx,
  )
}

fn run_withdraw(tx: Transaction) -> Bool {
  subscription.subscription_vault.withdraw(
    seed(),
    provider(),
    period,
    base_fee,
    Void,
    Script(policy()),
    tx,
  )
}

// ============================================================ Utils

test ascii_conversion() {
  and {
    int_to_ascii(0) == "0",
    int_to_ascii(7) == "7",
    int_to_ascii(12) == "12",
    int_to_ascii(1024) == "1024",
  }
}

test token_names_follow_cip67() {
  and {
    ref_name(1) == #"000643b04d656d62657231",
    user_name(42) == #"000de1404d656d6265723432",
  }
}

test fee_table() {
  and {
    fee_for_period(base_fee, 1) == 10 * ada,
    fee_for_period(base_fee, 2) == 10 * ada,
    fee_for_period(base_fee, 3) == 9 * ada,
    fee_for_period(base_fee, 5) == 9 * ada,
    fee_for_period(base_fee, 6) == 8 * ada,
    fee_for_period(base_fee, 100) == 8 * ada,
  }
}

/// Property: phí luôn thuộc {8, 9, 10} ADA và không bao giờ tăng theo kỳ.
test prop_fee_monotonic(k via fuzz.int_between(1, 10_000)) {
  let f = fee_for_period(base_fee, k)
  let g = fee_for_period(base_fee, k + 1)
  and {
    f >= 8 * ada,
    f <= 10 * ada,
    g <= f,
  }
}

/// Property: tên token khác nhau cho mọi id khác nhau (không đụng số thứ tự).
test prop_token_names_unique(
  (a, b) via fuzz.tuple(
    fuzz.int_between(1, 1_000_000),
    fuzz.int_between(1, 1_000_000),
  ),
) {
  a == b == ( ref_name(a) == ref_name(b) )
}

// ============================================================ InitCounter

type InitTamper {
  InitOk
  InitNoSeed
  InitTwoTokens
  InitBadDatum
  InitWrongAddr
}

fn init_tx(t: InitTamper) -> Transaction {
  let OutputReference { transaction_id, output_index } = seed()
  mocktail_tx()
    |> tx_in(
        t != InitNoSeed,
        transaction_id,
        output_index,
        assets.from_lovelace(5 * ada),
        user(),
      )
    |> tx_in(
        t == InitNoSeed,
        mock_tx_hash(9),
        0,
        assets.from_lovelace(5 * ada),
        user(),
      )
    |> mint(
        True,
        if t == InitTwoTokens {
          2
        } else {
          1
        },
        policy(),
        counter_name,
      )
    |> tx_out(
        True,
        if t == InitWrongAddr {
          attacker()
        } else {
          script_addr()
        },
        with_token(2 * ada, counter_name),
      )
    |> tx_out_inline_datum(
        True,
        counter_datum(
          if t == InitBadDatum {
            100
          } else {
            1
          },
        ),
      )
    |> complete()
}

test init_ok() {
  run_mint(InitCounter, init_tx(InitOk))
}

test init_fail_without_seed() fail {
  run_mint(InitCounter, init_tx(InitNoSeed))
}

test init_fail_two_counters() fail {
  run_mint(InitCounter, init_tx(InitTwoTokens))
}

test init_fail_bad_datum() fail {
  run_mint(InitCounter, init_tx(InitBadDatum))
}

test init_fail_counter_stolen() fail {
  run_mint(InitCounter, init_tx(InitWrongAddr))
}

// ============================================================ Subscribe

type SubTamper {
  SubOk
  SubUnderpay
  SubPushDeadline
  SubNoIncrement
  SubWrongId
  SubExtraMint
  SubFakeTier
  SubWideWindow
  SubNoUpperBound
  SubVaultToAttacker
  SubDrainCounter
  SubJunkToken
}

fn subscribe_tx(t: SubTamper) -> Transaction {
  let id = 5
  let minted_id = if t == SubWrongId {
    6
  } else {
    id
  }
  let lo = now
  let hi = if t == SubWideWindow {
    now + 3_600_000
  } else {
    now + 120_000
  }
  let next = if t == SubPushDeadline {
    lo + 365 * 24 * 3_600_000
  } else {
    lo + period
  }
  let vault_val = if t == SubJunkToken {
    vault_value(minted_id, 30 * ada) |> assets.add(#"abcd", "junk", 1)
  } else {
    vault_value(minted_id, 30 * ada)
  }
  mocktail_tx()
    // Counter input
    |> tx_in(
        True,
        mock_tx_hash(1),
        0,
        with_token(2 * ada, counter_name),
        script_addr(),
      )
    |> tx_in_inline_datum(True, counter_datum(id))
    // Ví người dùng
    |> tx_in(True, mock_tx_hash(2), 0, assets.from_lovelace(100 * ada), user())
    // Counter output
    |> tx_out(
        True,
        script_addr(),
        with_token(
          if t == SubDrainCounter {
            1 * ada
          } else {
            2 * ada
          },
          counter_name,
        ),
      )
    |> tx_out_inline_datum(
        True,
        counter_datum(
          if t == SubNoIncrement {
            id
          } else {
            id + 1
          },
        ),
      )
    // Vault output
    |> tx_out(
        True,
        if t == SubVaultToAttacker {
          attacker()
        } else {
          script_addr()
        },
        vault_val,
      )
    |> tx_out_inline_datum(
        True,
        vdatum(
          minted_id,
          if t == SubFakeTier {
            6
          } else {
            1
          },
          next,
        ),
      )
    // Phí kỳ 1 cho provider
    |> tx_out(
        True,
        provider(),
        assets.from_lovelace(
          if t == SubUnderpay {
            9 * ada
          } else {
            10 * ada
          },
        ),
      )
    // User NFT về ví người dùng
    |> tx_out(True, user(), with_token(2 * ada, user_name(minted_id)))
    |> mint(True, 1, policy(), ref_name(minted_id))
    |> mint(True, 1, policy(), user_name(minted_id))
    |> mint(t == SubExtraMint, 1, policy(), user_name(minted_id + 1))
    |> invalid_before(True, lo)
    |> invalid_hereafter(t != SubNoUpperBound, hi)
    |> complete()
    |> add_redeemer(True, Pair(Mint(policy()), as_data(Subscribe)))
}

fn as_data(r: MintRedeemer) -> Data {
  let d: Data = r
  d
}

test subscribe_ok() {
  run_mint(Subscribe, subscribe_tx(SubOk))
}

test subscribe_counter_spend_ok() {
  run_spend(counter_datum(5), TopUp, mock_utxo_ref(1, 0), subscribe_tx(SubOk))
}

test subscribe_fail_underpay_provider() fail {
  run_mint(Subscribe, subscribe_tx(SubUnderpay))
}

test subscribe_fail_push_deadline_far_future() fail {
  run_mint(Subscribe, subscribe_tx(SubPushDeadline))
}

test subscribe_fail_counter_not_incremented() fail {
  run_mint(Subscribe, subscribe_tx(SubNoIncrement))
}

test subscribe_fail_wrong_member_id() fail {
  run_mint(Subscribe, subscribe_tx(SubWrongId))
}

test subscribe_fail_extra_mint() fail {
  run_mint(Subscribe, subscribe_tx(SubExtraMint))
}

test subscribe_fail_fake_gold_tier() fail {
  run_mint(Subscribe, subscribe_tx(SubFakeTier))
}

test subscribe_fail_wide_validity_window() fail {
  run_mint(Subscribe, subscribe_tx(SubWideWindow))
}

test subscribe_fail_unbounded_validity() fail {
  run_mint(Subscribe, subscribe_tx(SubNoUpperBound))
}

test subscribe_fail_vault_to_attacker() fail {
  run_mint(Subscribe, subscribe_tx(SubVaultToAttacker))
}

test subscribe_fail_drain_counter() fail {
  run_mint(Subscribe, subscribe_tx(SubDrainCounter))
}

test subscribe_fail_junk_token_in_vault() fail {
  run_mint(Subscribe, subscribe_tx(SubJunkToken))
}

/// Tiêu counter mà không có redeemer Subscribe → bị chặn.
test counter_spend_fail_without_subscribe() fail {
  let tx = mocktail_tx()
    |> tx_in(
        True,
        mock_tx_hash(1),
        0,
        with_token(2 * ada, counter_name),
        script_addr(),
      )
    |> tx_in_inline_datum(True, counter_datum(5))
    |> tx_out(True, attacker(), with_token(2 * ada, counter_name))
    |> complete()
    |> add_redeemer(True, Pair(Mint(policy()), as_data(Burn)))
  run_spend(counter_datum(5), TopUp, mock_utxo_ref(1, 0), tx)
}

// ============================================================ TopUp

type TopUpTamper {
  TopUpOk
  TopUpChangeDatum
  TopUpDecrease
  TopUpStealNft
  TopUpJunk
}

fn topup_tx(t: TopUpTamper) -> Transaction {
  let d = vdatum(1, 2, now)
  let out_value = when t is {
    TopUpDecrease -> vault_value(1, 10 * ada)
    TopUpStealNft -> assets.from_lovelace(80 * ada)
    TopUpJunk -> vault_value(1, 80 * ada) |> assets.add(#"abcd", "junk", 1)
    _ -> vault_value(1, 80 * ada)
  }
  mocktail_tx()
    |> tx_in(True, mock_tx_hash(1), 0, vault_value(1, 30 * ada), script_addr())
    |> tx_in_inline_datum(True, d)
    |> tx_in(
        True,
        mock_tx_hash(2),
        0,
        assets.from_lovelace(100 * ada),
        attacker(),
      )
    |> tx_out(True, script_addr(), out_value)
    |> tx_out_inline_datum(
        True,
        if t == TopUpChangeDatum {
          vdatum(1, 2, now + 100 * period)
        } else {
          d
        },
      )
    |> tx_out(t == TopUpStealNft, attacker(), vault_value(1, 2 * ada))
    |> complete()
}

/// Người khác (attacker()) nạp hộ — hợp lệ vì TopUp mở cho mọi người.
test topup_ok_by_anyone() {
  run_spend(vdatum(1, 2, now), TopUp, mock_utxo_ref(1, 0), topup_tx(TopUpOk))
}

test topup_fail_tamper_datum() fail {
  run_spend(
    vdatum(1, 2, now),
    TopUp,
    mock_utxo_ref(1, 0),
    topup_tx(TopUpChangeDatum),
  )
}

test topup_fail_withdraw_instead() fail {
  run_spend(
    vdatum(1, 2, now),
    TopUp,
    mock_utxo_ref(1, 0),
    topup_tx(TopUpDecrease),
  )
}

test topup_fail_steal_reference_nft() fail {
  run_spend(
    vdatum(1, 2, now),
    TopUp,
    mock_utxo_ref(1, 0),
    topup_tx(TopUpStealNft),
  )
}

test topup_fail_junk_token() fail {
  run_spend(vdatum(1, 2, now), TopUp, mock_utxo_ref(1, 0), topup_tx(TopUpJunk))
}

// ============================================================ Charge (single)

type ChargeTamper {
  ChargeOk
  ChargeEarly
  ChargeNoSig
  ChargeOvercharge
  ChargeUnderpayProvider
  ChargeSkipPeriods
  ChargeEarlyNextDeadline
  ChargeFakeTier
  ChargeWideWindow
  ChargeSecondVault
}

/// Vault #id đã trả `paid` kỳ, hạn thu `due`; provider thu ở thời điểm `at`.
fn charge_tx(paid: Int, due: Int, at: Int, t: ChargeTamper) -> Transaction {
  let k = paid + 1
  let fee = fee_for_period(base_fee, k)
  let lo = if t == ChargeEarly {
    due - 60_000
  } else {
    at
  }
  let hi = if t == ChargeWideWindow {
    lo + 3_600_000
  } else {
    lo + 120_000
  }
  let taken = if t == ChargeOvercharge {
    base_fee
  } else {
    fee
  }
  let new_paid = if t == ChargeSkipPeriods {
    paid + 2
  } else {
    k
  }
  let new_next = if t == ChargeEarlyNextDeadline {
    due + period
  } else {
    hi + period
  }
  let out_datum = if t == ChargeFakeTier {
    // giữ nguyên số kỳ nhưng gắn nhãn Gold
    let d: Data = types.Vault {
      metadata: [Pair("tier", as_bytes("Gold"))],
      version: 1,
      extra: types.VaultState {
        member_id: 1,
        periods_paid: new_paid,
        next_charge: new_next,
      },
    }
    d
  } else {
    vdatum(1, new_paid, new_next)
  }
  mocktail_tx()
    |> tx_in(True, mock_tx_hash(1), 0, vault_value(1, 50 * ada), script_addr())
    |> tx_in_inline_datum(True, vdatum(1, paid, due))
    |> tx_in(
        t == ChargeSecondVault,
        mock_tx_hash(1),
        1,
        vault_value(2, 50 * ada),
        script_addr(),
      )
    |> tx_in_inline_datum(t == ChargeSecondVault, vdatum(2, paid, due))
    |> tx_out(True, script_addr(), vault_value(1, 50 * ada - taken))
    |> tx_out_inline_datum(True, out_datum)
    |> tx_out(
        t == ChargeSecondVault,
        script_addr(),
        vault_value(2, 50 * ada - taken),
      )
    |> tx_out_inline_datum(t == ChargeSecondVault, vdatum(2, k, hi + period))
    |> tx_out(
        True,
        provider(),
        assets.from_lovelace(
          if t == ChargeUnderpayProvider {
            fee - 1
          } else {
            taken
          },
        ),
      )
    |> required_signer_hash(t != ChargeNoSig, provider_pkh())
    |> invalid_before(True, lo)
    |> invalid_hereafter(True, hi)
    |> complete()
}

fn as_bytes(b: ByteArray) -> Data {
  let d: Data = b
  d
}

fn charge(paid: Int, due: Int, at: Int, t: ChargeTamper) -> Bool {
  run_spend(
    vdatum(1, paid, due),
    Charge,
    mock_utxo_ref(1, 0),
    charge_tx(paid, due, at, t),
  )
}

test charge_ok_bronze_period_2() {
  charge(1, now, now, ChargeOk)
}

/// Kỳ 3 → lên Silver, phí 9 ADA (TxHash "chạm mốc thăng hạng").
test charge_ok_upgrade_to_silver() {
  charge(2, now, now, ChargeOk)
}

test charge_ok_upgrade_to_gold() {
  charge(5, now, now + 10_000, ChargeOk)
}

/// Thu trễ 3 chu kỳ: chỉ thu 1 kỳ, hạn mới = thời điểm thu thực tế + 10'.
test charge_ok_late_no_backfill() {
  charge(1, now, now + 3 * period + 12_345, ChargeOk)
}

test charge_fail_early() fail {
  charge(1, now, now, ChargeEarly)
}

test charge_fail_not_provider() fail {
  charge(1, now, now, ChargeNoSig)
}

/// Silver mà vẫn thu 10 ADA → sai mức giá.
test charge_fail_wrong_price() fail {
  charge(2, now, now, ChargeOvercharge)
}

test charge_fail_underpay_provider() fail {
  charge(1, now, now, ChargeUnderpayProvider)
}

/// Thu trễ nhưng cố "truy thu" 2 kỳ.
test charge_fail_backfill_periods() fail {
  charge(1, now, now + 2 * period, ChargeSkipPeriods)
}

/// Provider thu trễ nhưng đặt hạn tiếp theo theo hạn cũ (thu dồn sớm hơn).
test charge_fail_next_deadline_from_old_due() fail {
  charge(1, now, now + 2 * period, ChargeEarlyNextDeadline)
}

test charge_fail_tamper_metadata() fail {
  charge(1, now, now, ChargeFakeTier)
}

test charge_fail_wide_validity_window() fail {
  charge(1, now, now, ChargeWideWindow)
}

/// Double Satisfaction: 2 vault, mỗi cái dùng redeemer Charge → bị chặn vì
/// Charge đơn lẻ chỉ cho phép đúng 1 script input.
test charge_fail_double_satisfaction() fail {
  charge(1, now, now, ChargeSecondVault)
}

// ============================================================ Cancel / Burn

type CancelTamper {
  CancelOk
  CancelOnlyUser
  CancelOtherCard
  CancelFakePolicy
}

fn cancel_tx(t: CancelTamper) -> Transaction {
  let (burn_policy, burn_id) = when t is {
    CancelOtherCard -> (policy(), 2)
    CancelFakePolicy -> (#"deadbeef", 1)
    _ -> (policy(), 1)
  }
  mocktail_tx()
    |> tx_in(True, mock_tx_hash(1), 0, vault_value(1, 40 * ada), script_addr())
    |> tx_in_inline_datum(True, vdatum(1, 3, now))
    |> tx_in(
        True,
        mock_tx_hash(2),
        0,
        with_token(2 * ada, user_name(burn_id)),
        user(),
      )
    |> tx_out(True, user(), assets.from_lovelace(41 * ada))
    |> mint(t != CancelOnlyUser, -1, burn_policy, ref_name(burn_id))
    |> mint(True, -1, burn_policy, user_name(burn_id))
    |> complete()
}

test cancel_ok() {
  and {
    run_spend(
      vdatum(1, 3, now),
      Cancel,
      mock_utxo_ref(1, 0),
      cancel_tx(CancelOk),
    ),
    run_mint(Burn, cancel_tx(CancelOk)),
  }
}

test cancel_fail_burn_only_user_nft() fail {
  run_spend(
    vdatum(1, 3, now),
    Cancel,
    mock_utxo_ref(1, 0),
    cancel_tx(CancelOnlyUser),
  )
}

test burn_fail_orphan_user_nft() fail {
  run_mint(Burn, cancel_tx(CancelOnlyUser))
}

/// Dùng thẻ #2 (của mình) để hủy vault #1 (của người khác).
test cancel_fail_with_other_members_card() fail {
  run_spend(
    vdatum(1, 3, now),
    Cancel,
    mock_utxo_ref(1, 0),
    cancel_tx(CancelOtherCard),
  )
}

/// Thẻ giả cùng tên nhưng khác policy.
test cancel_fail_with_fake_card() fail {
  run_spend(
    vdatum(1, 3, now),
    Cancel,
    mock_utxo_ref(1, 0),
    cancel_tx(CancelFakePolicy),
  )
}

test burn_fail_counter_token() fail {
  let tx = mocktail_tx()
    |> mint(True, -1, policy(), counter_name)
    |> complete()
  run_mint(Burn, tx)
}

test burn_fail_positive_quantity() fail {
  let tx = mocktail_tx()
    |> mint(True, 1, policy(), ref_name(1))
    |> mint(True, 1, policy(), user_name(1))
    |> complete()
  run_mint(Burn, tx)
}

// ============================================================ Batch Collect

type BatchTamper {
  BatchOk
  BatchUnderpay
  BatchNoSig
  BatchOneEarly
  BatchSwappedOutputs
  BatchWithCounter
  BatchPayoutToAttacker
}

/// Vault #1: kỳ 2 (10 ADA) | Vault #2: kỳ 4 (9 ADA).
fn batch_out_value(id: Int) -> Value {
  if id == 1 {
    vault_value(1, 40 * ada)
  } else {
    vault_value(2, 41 * ada)
  }
}

fn batch_out_datum(id: Int, next: Int) -> Data {
  if id == 1 {
    vdatum(1, 2, next)
  } else {
    vdatum(2, 4, next)
  }
}

/// 3 vault thuộc 3 hạng: Bronze (kỳ 2 → 10), Silver (kỳ 4 → 9), Gold (kỳ 7 → 8).
fn batch_tx(t: BatchTamper) -> Transaction {
  let lo = now
  let hi = now + 120_000
  let next = hi + period
  let due3 = if t == BatchOneEarly {
    now + 1
  } else {
    now
  }
  let total = 10 * ada + 9 * ada + 8 * ada
  let (o1, o2) = if t == BatchSwappedOutputs {
    (2, 1)
  } else {
    (1, 2)
  }
  mocktail_tx()
    |> tx_in(True, mock_tx_hash(1), 0, vault_value(1, 50 * ada), script_addr())
    |> tx_in_inline_datum(True, vdatum(1, 1, now))
    |> tx_in(True, mock_tx_hash(1), 1, vault_value(2, 50 * ada), script_addr())
    |> tx_in_inline_datum(True, vdatum(2, 3, now))
    |> tx_in(True, mock_tx_hash(1), 2, vault_value(3, 50 * ada), script_addr())
    |> tx_in_inline_datum(True, vdatum(3, 6, due3))
    |> tx_in(
        t == BatchWithCounter,
        mock_tx_hash(1),
        3,
        with_token(2 * ada, counter_name),
        script_addr(),
      )
    |> tx_in_inline_datum(t == BatchWithCounter, counter_datum(9))
    |> tx_in(
        True,
        mock_tx_hash(4),
        0,
        assets.from_lovelace(10 * ada),
        provider(),
      )
    |> tx_out(True, script_addr(), batch_out_value(o1))
    |> tx_out_inline_datum(True, batch_out_datum(o1, next))
    |> tx_out(True, script_addr(), batch_out_value(o2))
    |> tx_out_inline_datum(True, batch_out_datum(o2, next))
    |> tx_out(True, script_addr(), vault_value(3, 42 * ada))
    |> tx_out_inline_datum(True, vdatum(3, 7, next))
    |> tx_out(
        t == BatchWithCounter,
        script_addr(),
        with_token(2 * ada, counter_name),
      )
    |> tx_out_inline_datum(t == BatchWithCounter, counter_datum(9))
    |> tx_out(
        True,
        if t == BatchPayoutToAttacker {
          attacker()
        } else {
          provider()
        },
        assets.from_lovelace(
          if t == BatchUnderpay {
            total - 1
          } else {
            total
          },
        ),
      )
    |> required_signer_hash(t != BatchNoSig, provider_pkh())
    |> script_withdrawal(True, policy(), 0)
    |> invalid_before(True, lo)
    |> invalid_hereafter(True, hi)
    |> complete()
}

test batch_ok_three_tiers() {
  run_withdraw(batch_tx(BatchOk))
}

test batch_spend_delegates_to_withdraw() {
  run_spend(
    vdatum(1, 1, now),
    BatchCharge,
    mock_utxo_ref(1, 0),
    batch_tx(BatchOk),
  )
}

test batch_spend_fail_without_withdraw() fail {
  let tx = Transaction { ..batch_tx(BatchOk), withdrawals: [] }
  run_spend(vdatum(1, 1, now), BatchCharge, mock_utxo_ref(1, 0), tx)
}

test batch_fail_underpay() fail {
  run_withdraw(batch_tx(BatchUnderpay))
}

test batch_fail_not_provider() fail {
  run_withdraw(batch_tx(BatchNoSig))
}

test batch_fail_one_vault_not_due() fail {
  run_withdraw(batch_tx(BatchOneEarly))
}

test batch_fail_outputs_misordered() fail {
  run_withdraw(batch_tx(BatchSwappedOutputs))
}

test batch_fail_sneak_counter() fail {
  run_withdraw(batch_tx(BatchWithCounter))
}

test batch_fail_payout_redirected() fail {
  run_withdraw(batch_tx(BatchPayoutToAttacker))
}

// ============================================================ Publish

test publish_register_ok() {
  subscription.subscription_vault.publish(
    seed(),
    provider(),
    period,
    base_fee,
    Void,
    RegisterCredential { credential: Script(policy()), deposit: Never },
    placeholder,
  )
}

test publish_unregister_fail() fail {
  subscription.subscription_vault.publish(
    seed(),
    provider(),
    period,
    base_fee,
    Void,
    UnregisterCredential { credential: Script(policy()), refund: Never },
    placeholder,
  )
}

// Tránh cảnh báo import thừa khi sửa test.
test withdraw_purpose_shape() {
  Withdraw(Script(policy())) != Mint(policy())
}

// ============================================================ Off-chain parity
// Hex dưới đây sinh ra bởi dapp/src/lib/vault/protocol.ts (MeshJS). Test này
// khóa "hợp đồng dữ liệu" giữa on-chain và off-chain: đổi một bên mà quên bên
// kia → test đỏ ngay.

test offchain_vault_datum_parity() {
  cbor.serialise(vdatum(12, 3, 1_700_000_600_000)) == #"d8799fa7446e616d654a4d656d6265722023313245696d616765582c68747470733a2f2f706c616365686f6c642e636f2f353132783531322f706e673f746578743d53494c56455244746965724653696c766572496d656d6265725f69640c4c706572696f64735f706169640348646973636f756e740a4b6e6578745f6368617267651b0000018bcfee8fc001d8799f0c031b0000018bcfee8fc0ffff"
}

test offchain_counter_datum_parity() {
  cbor.serialise(counter_datum(7)) == #"d87a9f07ff"
}

// ============================================================ Property-based
// Fuzz ngẫu nhiên số kỳ / thời điểm / số tiền. Test có `fail` yêu cầu MỌI mẫu
// sinh ra đều bị validator từ chối.

/// Dựng tx Charge tổng quát: vault đã trả `paid` kỳ, hạn `due`, lower bound `lo`,
/// Provider lấy `taken` lovelace và ghi `new_paid` vào datum mới.
fn charge_generic(
  paid: Int,
  due: Int,
  lo: Int,
  taken: Int,
  new_paid: Int,
) -> Transaction {
  let hi = lo + 120_000
  mocktail_tx()
    |> tx_in(True, mock_tx_hash(1), 0, vault_value(1, 500 * ada), script_addr())
    |> tx_in_inline_datum(True, vdatum(1, paid, due))
    |> tx_out(True, script_addr(), vault_value(1, 500 * ada - taken))
    |> tx_out_inline_datum(True, vdatum(1, new_paid, hi + period))
    |> tx_out(True, provider(), assets.from_lovelace(taken))
    |> required_signer_hash(True, provider_pkh())
    |> invalid_before(True, lo)
    |> invalid_hereafter(True, hi)
    |> complete()
}

fn run_charge(paid: Int, due: Int, tx: Transaction) -> Bool {
  run_spend(vdatum(1, paid, due), Charge, mock_utxo_ref(1, 0), tx)
}

/// Mọi hạng, mọi độ trễ: thu đúng 1 kỳ với đúng mức phí luôn hợp lệ.
test prop_charge_valid_any_tier_any_delay(
  (paid, delay) via fuzz.tuple(
    fuzz.int_between(1, 60),
    fuzz.int_between(0, 2_592_000_000),
  ),
) {
  let fee = fee_for_period(base_fee, paid + 1)
  run_charge(paid, now, charge_generic(paid, now, now + delay, fee, paid + 1))
}

/// Thu sớm dù chỉ 1 ms đều bị chặn.
test prop_charge_early_always_rejected(
  (paid, early) via fuzz.tuple(
    fuzz.int_between(1, 60),
    fuzz.int_between(1, 2_592_000_000),
  ),
) fail {
  let fee = fee_for_period(base_fee, paid + 1)
  run_charge(paid, now, charge_generic(paid, now, now - early, fee, paid + 1))
}

/// Bất kỳ số tiền nào khác đúng mức phí của kỳ đều bị chặn (thu thừa / thu thiếu).
test prop_charge_wrong_amount_rejected(
  (paid, taken) via fuzz.tuple(
    fuzz.int_between(1, 60),
    fuzz.int_between(1, 100_000_000),
  ),
) fail {
  let fee = fee_for_period(base_fee, paid + 1)
  let taken = if taken == fee {
    fee + 1
  } else {
    taken
  }
  run_charge(paid, now, charge_generic(paid, now, now, taken, paid + 1))
}

/// Truy thu (ghi nhận từ 2 kỳ trở lên trong 1 lần thu) luôn bị chặn.
test prop_charge_backfill_rejected(
  (paid, extra) via fuzz.tuple(fuzz.int_between(1, 60), fuzz.int_between(2, 20)),
) fail {
  let fee = fee_for_period(base_fee, paid + 1)
  run_charge(
    paid,
    now,
    charge_generic(paid, now, now + extra * period, fee * extra, paid + extra),
  )
}

/// Subscribe: đẩy hạn thu đầu tiên ra sau `lower_bound + period` dù 1 ms cũng bị chặn.
test prop_subscribe_push_deadline_rejected(
  push via fuzz.int_between(1, 1_000_000_000),
) fail {
  let tx = subscribe_tx(SubOk)
  let lo = now
  // thay datum vault (output thứ 2) bằng hạn bị đẩy lùi
  expect [counter_out, vault_out, ..rest] = tx.outputs
  let pushed = Output {
    ..vault_out,
    datum: InlineDatum(vdatum(5, 1, lo + period + push)),
  }
  run_mint(
    Subscribe,
    Transaction { ..tx, outputs: [counter_out, pushed, ..rest] },
  )
}

/// Batch với lô ngẫu nhiên 1..6 vault, mỗi vault ở hạng ngẫu nhiên: tổng phí
/// phải khớp chính xác và tx hợp lệ.
test prop_batch_random_lot(
  paids via fuzz.list_between(fuzz.int_between(1, 30), 1, 6),
) {
  let lo = now
  let hi = now + 120_000
  let indexed = list.indexed_map(paids, fn(i, p) { (i + 1, p) })
  let total = list.foldl(
    indexed,
    0,
    fn((_, p), acc) { acc + fee_for_period(base_fee, p + 1) },
  )
  let with_inputs = list.foldl(
    indexed,
    mocktail_tx(),
    fn((id, p), m) {
      m
        |> tx_in(
            True,
            mock_tx_hash(1),
            id,
            vault_value(id, 50 * ada),
            script_addr(),
          )
        |> tx_in_inline_datum(True, vdatum(id, p, now))
    },
  )
  let with_outputs = list.foldl(
    indexed,
    with_inputs,
    fn((id, p), m) {
      m
        |> tx_out(
            True,
            script_addr(),
            vault_value(id, 50 * ada - fee_for_period(base_fee, p + 1)),
          )
        |> tx_out_inline_datum(True, vdatum(id, p + 1, hi + period))
    },
  )
  let tx = with_outputs
    |> tx_out(True, provider(), assets.from_lovelace(total))
    |> required_signer_hash(True, provider_pkh())
    |> script_withdrawal(True, policy(), 0)
    |> invalid_before(True, lo)
    |> invalid_hereafter(True, hi)
    |> complete()
  run_withdraw(tx)
}

// ============================================================ Audit findings

/// [AUDIT-1] "Vault giả": UTxO tại địa chỉ script chép y datum của vault #1 nhưng
/// không có Reference NFT, tiêu cùng vault thật để dùng chung 1 output.
test topup_fail_fake_vault_without_nft() fail {
  let d = vdatum(1, 2, now)
  let tx = mocktail_tx()
    |> tx_in(True, mock_tx_hash(1), 0, vault_value(1, 30 * ada), script_addr())
    |> tx_in_inline_datum(True, d)
    |> tx_in(
        True,
        mock_tx_hash(1),
        1,
        assets.from_lovelace(2 * ada),
        script_addr(),
      )
    |> tx_in_inline_datum(True, d)
    |> tx_out(True, script_addr(), vault_value(1, 31 * ada))
    |> tx_out_inline_datum(True, d)
    |> complete()
  run_spend(d, TopUp, mock_utxo_ref(1, 1), tx)
}

/// [AUDIT-2] Gắn reference script vào Counter output để phình UTxO (DoS) bị chặn.
test subscribe_fail_counter_with_reference_script() fail {
  let tx = subscribe_tx(SubOk)
  expect [counter_out, ..rest] = tx.outputs
  let bloated = Output { ..counter_out, reference_script: Some(#"deadbeef") }
  run_mint(Subscribe, Transaction { ..tx, outputs: [bloated, ..rest] })
}
