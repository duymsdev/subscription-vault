//// Kiểu dữ liệu on-chain của Subscription Vault.

/// Trạng thái gói thuê bao, nằm trong trường `extra` của datum CIP-68.
pub type VaultState {
  /// Số thứ tự thẻ (#1, #2, ...) — lấy từ Counter khi Subscribe.
  member_id: Int,
  /// Số kỳ đã thanh toán (Subscribe = kỳ 1).
  periods_paid: Int,
  /// Hạn thu phí kỳ tiếp theo (POSIX ms).
  next_charge: Int,
}

/// Datum chung cho mọi UTxO nằm ở địa chỉ script.
///
/// `Vault` là constructor đầu tiên nên được encode thành
/// `Constr 0 [metadata, version, extra]` — đúng chuẩn datum CIP-68 —
/// nhờ đó UTxO giữ Reference NFT (100) đọc được bởi ví/explorer.
pub type SubDatum {
  Vault { metadata: Pairs<ByteArray, Data>, version: Int, extra: VaultState }
  /// UTxO toàn cục giữ "counter token", cấp số thứ tự tự tăng (Module 04).
  Counter { next_id: Int }
}

pub type MintRedeemer {
  /// Đúc counter token một lần duy nhất (one-shot theo `seed`).
  InitCounter
  /// Đăng ký mới: đúc cặp (100) + (222) với số thứ tự `next_id`.
  Subscribe
  /// Đốt cặp (100) + (222) — dùng cùng `Cancel`.
  Burn
}

pub type SpendRedeemer {
  /// Nạp thêm ADA — ai cũng làm được.
  TopUp
  /// Provider thu phí 1 vault (single).
  Charge
  /// Provider thu phí hàng loạt — logic nằm ở handler `withdraw`.
  BatchCharge
  /// Người giữ User NFT (222) hủy gói, đốt cặp thẻ, rút hết ADA.
  Cancel
}
