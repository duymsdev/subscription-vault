//// Hàm thuần (pure) dùng chung: tên token CIP-68, bảng hạng thẻ, metadata.

use aiken/builtin
use aiken/collection/list
use aiken/interval.{Finite}
use aiken/primitive/bytearray
use cardano/address.{Address, VerificationKey}
use cardano/assets.{AssetName, PolicyId, Value}
use cardano/transaction.{Output, ValidityRange}
use subscription/types.{SubDatum, Vault, VaultState}

/// CIP-67 label (100) — Reference NFT.
pub const label_ref: ByteArray = #"000643b0"

/// CIP-67 label (222) — User NFT.
pub const label_user: ByteArray = #"000de140"

/// Tên asset của counter token (không mang label CIP-67).
pub const counter_name: AssetName = "SubVaultCounter"

/// Độ rộng tối đa của validity range (ms). Chặn việc dựng tx với khoảng
/// thời gian quá rộng để "dịch" hạn thu phí.
pub const max_validity_window: Int = 300_000

/// Version datum CIP-68 (1 = phiên bản cơ bản).
pub const cip68_version: Int = 1

// ---------------------------------------------------------------- Tên token

/// Đổi số nguyên không âm sang chuỗi ASCII thập phân.
/// Viết tay thay cho `string.from_int` (dùng CBOR diagnostic) để rẻ ExUnits hơn.
pub fn int_to_ascii(n: Int) -> ByteArray {
  do_int_to_ascii(n / 10, bytearray.push(#"", 48 + n % 10))
}

fn do_int_to_ascii(n: Int, acc: ByteArray) -> ByteArray {
  if n == 0 {
    acc
  } else {
    do_int_to_ascii(n / 10, bytearray.push(acc, 48 + n % 10))
  }
}

/// Phần thân tên token: "Member" ++ id, ví dụ "Member12".
pub fn token_body(member_id: Int) -> ByteArray {
  bytearray.concat("Member", int_to_ascii(member_id))
}

pub fn ref_name(member_id: Int) -> AssetName {
  bytearray.concat(label_ref, token_body(member_id))
}

pub fn user_name(member_id: Int) -> AssetName {
  bytearray.concat(label_user, token_body(member_id))
}

// ---------------------------------------------------------- Hạng thẻ & phí

/// % giảm giá áp cho kỳ thứ `k` (1-indexed).
/// Kỳ 1-2: Bronze 0% | Kỳ 3-5: Silver 10% | Kỳ 6+: Gold 20%.
pub fn discount_of(k: Int) -> Int {
  if k >= 6 {
    20
  } else if k >= 3 {
    10
  } else {
    0
  }
}

pub fn tier_of(k: Int) -> ByteArray {
  if k >= 6 {
    "Gold"
  } else if k >= 3 {
    "Silver"
  } else {
    "Bronze"
  }
}

fn tier_image(k: Int) -> ByteArray {
  if k >= 6 {
    "https://placehold.co/512x512/png?text=GOLD"
  } else if k >= 3 {
    "https://placehold.co/512x512/png?text=SILVER"
  } else {
    "https://placehold.co/512x512/png?text=BRONZE"
  }
}

/// Phí thực thu cho kỳ thứ `k`. Với base 10 ADA: 10 / 9 / 8 ADA.
pub fn fee_for_period(base_fee: Int, k: Int) -> Int {
  base_fee * ( 100 - discount_of(k) ) / 100
}

// ---------------------------------------------------------------- Datum

/// Dựng datum CIP-68 *duy nhất hợp lệ* cho một trạng thái.
/// Validator luôn so sánh output datum với kết quả hàm này → không thể
/// "sửa lậu" metadata (đổi tier, đổi next_charge, ...).
pub fn vault_datum(
  member_id: Int,
  periods_paid: Int,
  next_charge: Int,
) -> SubDatum {
  let id_data: Data = member_id
  let paid_data: Data = periods_paid
  let next_data: Data = next_charge
  let discount_data: Data = discount_of(periods_paid)
  let name_data: Data = bytearray.concat("Member #", int_to_ascii(member_id))
  let image_data: Data = tier_image(periods_paid)
  let tier_data: Data = tier_of(periods_paid)
  Vault {
    metadata: [
      Pair("name", name_data), Pair("image", image_data),
      Pair("tier", tier_data), Pair("member_id", id_data),
      Pair("periods_paid", paid_data), Pair("discount", discount_data),
      Pair("next_charge", next_data),
    ],
    version: cip68_version,
    extra: VaultState { member_id, periods_paid, next_charge },
  }
}

// ---------------------------------------------------------------- Helpers

/// Đọc nhanh `VaultState` (trường thứ 3 của datum CIP-68) mà KHÔNG cast toàn bộ
/// metadata — tiết kiệm đáng kể ExUnits (metadata có 7 cặp key/value).
///
/// An toàn vì mọi nơi gọi đều kiểm tra UTxO đang giữ Reference NFT khớp
/// `member_id`; NFT đó chỉ có thể nằm trong UTxO mà validator đã kiểm datum.
pub fn vault_state_of(raw: Data) -> VaultState {
  expect [_, _, extra] = builtin.unconstr_fields(raw)
  expect state: VaultState = extra
  state
}

/// Lấy (lower, upper) của validity range; bắt buộc hữu hạn và không quá rộng.
pub fn tight_bounds(range: ValidityRange) -> (Int, Int) {
  expect Finite(lo) = range.lower_bound.bound_type
  expect Finite(hi) = range.upper_bound.bound_type
  expect hi - lo <= max_validity_window
  (lo, hi)
}

/// Value chỉ gồm ADA + đúng 1 token (policy, name). Chặn "token dust" bị
/// nhét vào vault làm phình UTxO / tăng chi phí.
pub fn only_token(value: Value, policy: PolicyId, name: AssetName) -> Bool {
  assets.without_lovelace(value) == assets.from_asset(policy, name, 1)
}

pub fn signed_by(address: Address, signatories: List<ByteArray>) -> Bool {
  expect VerificationKey(pkh) = address.payment_credential
  list.has(signatories, pkh)
}

/// Tổng lovelace gửi tới `address` trong các output.
pub fn paid_to(outputs: List<Output>, address: Address) -> Int {
  list.foldl(
    outputs,
    0,
    fn(o, acc) {
      if o.address == address {
        acc + assets.lovelace_of(o.value)
      } else {
        acc
      }
    },
  )
}
