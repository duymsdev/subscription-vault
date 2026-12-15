# 🔐 Web3 Subscription Vault

> Đồ án cuối khóa **Building with Aiken** — Giao thức thu phí thuê bao định kỳ (*pull-payment*) & thẻ hội viên động **CIP-68** trên **Cardano Preprod**.
> Công nghệ: **Aiken v1.1.24 (Plutus V3)** · **MeshJS 1.9.2** · **Next.js 15**

| | |
|---|---|
| Nhà cung cấp | `addr_test1...` *(điền sau khi chạy `setup`)* |
| Script hash / Policy ID | `...` |
| Vault address | `addr_test1w...` |
| Chu kỳ / Phí gốc | 10 phút (`600_000` ms) / 10 ADA (`10_000_000` lovelace) |

---

## 1. Kiến trúc

```
subscription-vault/
├── onchain/                       # Aiken
│   ├── lib/subscription/
│   │   ├── types.ak               # Datum CIP-68, redeemers
│   │   ├── utils.ak               # tên token, bảng hạng, dựng datum chuẩn
│   │   └── logic.ak               # luật cho từng hành động (thuần, dễ test)
│   └── validators/
│       ├── subscription.ak        # multi-validator: mint / spend / withdraw / publish
│       └── subscription.test.ak   # 63 test (mocktail + property-based)
├── dapp/                          # Next.js + MeshJS
│   ├── src/lib/vault/             # off-chain dùng chung cho UI & CLI
│   │   ├── protocol.ts            # bảng phí, datum JSON, phân loại trạng thái
│   │   ├── script.ts              # apply params → script hash/address
│   │   └── tx.ts                  # tx builders (Subscribe/TopUp/Charge/Batch/Cancel)
│   ├── src/app/                   # /subscriber, /provider, /api/blockfrost (proxy)
│   ├── scripts/cli.ts             # CLI tạo TxHash trên Preprod
│   └── tests/                     # vitest: unit + E2E offline (script thật + Scalus)
└── docs/txlog.preprod.jsonl       # log TxHash/Fee/ExUnits do CLI ghi tự động
```

### Một script — bốn vai trò

`subscription_vault(seed, provider, period, base_fee)` là **một multi-validator Plutus V3**, nên
`policy id == script hash == stake credential`:

| Handler | Vai trò |
|---|---|
| `mint` | `InitCounter` (one-shot nhờ `seed`), `Subscribe` (đúc cặp 100/222), `Burn` (đốt theo cặp) |
| `spend` | Khóa **Counter UTxO** và các **Vault UTxO**; redeemer `TopUp / Charge / BatchCharge / Cancel` |
| `withdraw` | **Withdraw-zero trick** cho Batch Collect — logic nặng chạy **1 lần / tx** |
| `publish` | Chỉ cho phép *đăng ký* stake credential (cần cho withdraw-zero); cấm hủy đăng ký/ủy quyền |

`seed` là tham số thứ 4 (ngoài 3 tham số chuẩn của đề) để counter token là duy nhất toàn cục — cùng mô hình Module 04.

### Dữ liệu on-chain

```
Counter UTxO : value = ADA + "SubVaultCounter"   datum = Counter { next_id }
Vault UTxO   : value = ADA trả trước + (100)MemberN
               datum = Constr 0 [ metadata, version = 1, extra = VaultState { member_id, periods_paid, next_charge } ]
User NFT     : (222)MemberN nằm trong ví người dùng → quyền sở hữu gói
```

Metadata CIP-68 (`name, image, tier, member_id, periods_paid, discount, next_charge`) **được dựng lại hoàn toàn trên chuỗi** từ
`(member_id, periods_paid, next_charge)` bằng `utils.vault_datum`. Validator so sánh **toàn bộ datum output** với kết quả này,
nên không có đường nào “sửa lậu” metadata (đổi tier, đổi hạn, …). Thẻ tự lên hạng Bronze → Silver → Gold khi `periods_paid` tăng.

### Luật nghiệp vụ & cách chặn tấn công

| Hành động | Luật | Chống gian lận |
|---|---|---|
| **Subscribe** | tiêu Counter, `next_id+1`; đúc đúng `(100)` + `(222)` số `next_id`; trả ≥ 10 ADA cho Provider; vault `periods_paid = 1`, `next_charge = lower_bound + 10'` | `lower_bound ≤ thời điểm thật` → người dùng **không thể đẩy hạn ra xa**; validity range bắt buộc hữu hạn & ≤ 5'; vault chỉ được chứa ADA + đúng 1 NFT (chặn token rác) |
| **TopUp** | ai cũng được; giữ nguyên address, datum, (100); ADA tăng | so sánh datum byte-by-byte |
| **Charge** | chỉ Provider ký; `lower_bound ≥ next_charge`; thu **đúng 1 kỳ** theo giá của kỳ `k = paid+1` (10/9/8 ADA); `next_charge' = upper_bound + 10'` | `upper_bound ≥ thời điểm thật` → Provider **không thể kéo hạn kế tiếp về sớm**; thu trễ **không truy thu**; chỉ cho phép **1 script input** → không Double Satisfaction |
| **Batch Collect** | `withdraw` duyệt mọi script input 1 lượt, `outputs[i]` là output nối tiếp của input thứ `i`, `outputs[n]` trả Provider ≥ tổng phí | mỗi input/output được “tiêu thụ” đúng 1 lần (zip theo thứ tự) → không Double Satisfaction; counter lẫn vào batch bị từ chối |
| **Cancel** | phải đốt `(100)` **và** `(222)` của **chính** member_id trong datum | đốt được (222) ⇔ đang giữ thẻ; thẻ giả (khác policy) / thẻ của member khác đều bị từ chối; không thể đốt lẻ (222) làm vault mồ côi |

Nguyên tắc chọn mốc thời gian: **dùng mốc bất lợi cho người dựng tx** (Subscribe dùng `lower`, Charge dùng `upper`), nên dù ai cố
chỉnh validity range cũng chỉ tự làm hại mình.

---

## 2. Kiểm thử

### On-chain — `aiken check`

```bash
cd onchain
aiken check        # 63 tests: 61 unit (mocktail) + 2 property-based (fuzz)
aiken build        # sinh plutus.json
```

Mỗi kịch bản tấn công dùng **cùng một tx builder**, chỉ đổi đúng 1 chi tiết (kiểu `Tamper`) → test `fail` chứng minh validator
chặn đúng chi tiết đó. Có cả test **parity**: CBOR datum do Aiken sinh phải trùng byte với datum MeshJS sinh.

| Nhóm | Happy path | Tấn công bị chặn |
|---|---|---|
| Init | one-shot | không có seed, đúc 2 counter, datum sai, gửi counter ra ngoài |
| Subscribe | ✔ | trả thiếu phí, đẩy hạn 1 năm, không tăng counter, sai số thứ tự, đúc thừa, tự gán Gold, validity rộng/vô hạn, vault gửi attacker, rút ADA counter, token rác |
| TopUp | nạp hộ | sửa datum, rút tiền, lấy trộm (100), token rác |
| Charge | Bronze, lên Silver, lên Gold, thu trễ | **thu sớm**, không phải Provider, **sai mức giá**, trả Provider thiếu, **truy thu 2 kỳ**, hạn mới tính từ hạn cũ, **sửa lậu metadata**, validity rộng, **Double Satisfaction** |
| Cancel/Burn | ✔ | đốt lẻ 222, **thẻ của người khác**, **thẻ giả**, đốt counter, “burn” số dương |
| Batch | 3 hạng | trả thiếu, không ký, 1 vault chưa tới hạn, đảo thứ tự output, lẫn counter, chuyển hướng payout, spend thiếu withdrawal |
| Property | phí ∈ {8,9,10} ADA và không tăng theo kỳ; tên token đơn ánh theo id | |

### Off-chain — `npm test`

```bash
cd dapp && npm install && npm test   # 16 tests vitest
```

`tests/e2e.test.ts` chạy **tx builder thật + validator thật (plutus.json) + Scalus evaluator** trên một ledger giả lập trong bộ nhớ
(`tests/emulator.ts`): init → deploy ref script → register stake → subscribe ×3 → topup → charge (đúng hạn, trễ + lên hạng) →
batch → cancel, cộng một test tấn công (Provider tự dựng tx thu sai giá → script từ chối) và đo khả năng mở rộng Batch.

---

## 3. Chạy local & deploy Preprod

Yêu cầu: Node ≥ 20, Aiken v1.1.24, tài khoản [Blockfrost](https://blockfrost.io) (Preprod), ví CIP-30 (Eternl/Lace) ở Preprod.

```bash
# 1) Build contract
cd onchain && aiken check && aiken build && cd ..

# 2) Cài dapp + đồng bộ blueprint
cd dapp && npm install && npm run sync:blueprint
cp .env.example .env.local          # điền BLOCKFROST_PROJECT_ID

# 3) Tạo 3 ví testnet cho CLI, xin tADA từ faucet cho ví PROVIDER rồi chia cho user1/user2
npm run cli -- wallets              # dán 3 dòng *_MNEMONIC vào .env.local
#    → faucet: https://docs.cardano.org/cardano-testnets/tools/faucet (Preprod, dán địa chỉ PROVIDER)
npm run cli -- fund                 # provider gửi 300+10 ADA cho mỗi user, tạo UTxO seed 50 ADA + collateral

# 4) Setup protocol (Provider ký): init counter → deploy reference script → register stake
npm run cli -- setup                # ghi src/config/deployment.json

# 5) Chạy web
npm run dev                         # http://localhost:3000
```

> ⚠️ `deployment.json` gắn với `providerAddress` và seed UTxO. Đổi code Aiken ⇒ script hash đổi ⇒ phải `setup` lại.

### Kịch bản tạo đủ TxHash nộp bài

```bash
npm run cli -- subscribe user1 80      # Member #1
npm run cli -- subscribe user2 80      # Member #2
npm run cli -- subscribe user1 80      # Member #3
npm run cli -- subscribe user2 80      # Member #4
npm run cli -- topup user2 1 20        # user2 nạp hộ cho #1
# đợi 10' ...
npm run cli -- charge 1                # kỳ 2 (Bronze, 10 ADA) — đúng hạn
# đợi 10' ...
npm run cli -- charge 1                # kỳ 3 → lên SILVER (9 ADA)  ← mốc thăng hạng
# đợi > 20' rồi mới thu (bỏ lỡ ≥ 1 chu kỳ)
npm run cli -- charge 1                # thu trễ: chỉ 1 kỳ, hạn trượt theo thời điểm thu
npm run cli -- batch 2,3,4             # Batch Collect đúng 3 gói đến hạn
npm run cli -- cancel user2 2          # hủy gói (#2 đã được batch thu ở trên)
npm run cli -- status
```

Mọi lệnh tự ghi `docs/txlog.preprod.jsonl` (TxHash, fee, ExUnits) để điền bảng dưới.

---

## 4. Preprod TxHash

> Điền từ `docs/txlog.preprod.jsonl` sau khi chạy kịch bản trên.

| # | Giao dịch | TxHash | Fee (ADA) | Mem | Steps |
|---|---|---|---|---|---|
| 0 | Init counter | | | | |
| 0 | Deploy reference script | | | – | – |
| 0 | Register stake (publish) | | | | |
| 1 | Subscribe (Member #1) | | | | |
| 2 | TopUp (nạp hộ #1) | | | | |
| 3 | Cancel | | | | |
| 4 | Charge đúng hạn — **lên Silver (kỳ 3, 9 ADA)** | | | | |
| 5 | Charge quá hạn (thu trễ) | | | | |
| 6 | **Batch Collect 3 gói** | | | | |

### Thống kê phí (ước lượng offline, cùng protocol params mặc định)

Số liệu từ `npm test` (Scalus evaluator, dùng reference script):

| Giao dịch | Fee (ADA) | Mem | Steps | Size (B) |
|---|---|---|---|---|
| Subscribe | 0.308 | 401,738 | 150,278,038 | 977 |
| TopUp | 0.271 | 156,643 | 56,529,939 | 612 |
| Charge (1 vault) | 0.294 | 364,385 | 129,384,621 | 724 |
| Cancel | 0.268 | 211,271 | 65,776,353 | 441 |
| Batch Collect 3 vault | 0.363 | 849,464 | 303,630,467 | 1,378 |

**Khả năng mở rộng của Batch Collect (withdraw-zero):**

| Số vault | Fee (ADA) | Fee / vault | Mem (% max tx) | Steps (% max tx) | Size (B) |
|---|---|---|---|---|---|
| 1 | 0.294 | 0.294 | 2.4% | 1.2% | 774 |
| 3 | 0.362 | 0.121 | 6.0% | 3.0% | 1,376 |
| 5 | 0.433 | 0.087 | 9.8% | 5.0% | 1,980 |
| 10 | 0.619 | 0.062 | 19.7% | 10.3% | 3,494 |
| 14 | 0.776 | 0.055 | 28.3% | 15.1% | 4,710 |

Chi phí tăng **tuyến tính** (~0.035 ADA & ~290k mem cho mỗi vault thêm), so với 0.294 ADA/vault khi thu lẻ → **rẻ hơn ~5 lần** ở lô 14.
UI giới hạn 30 vault/batch (~62% mem tối đa, ~10KB < 16KB).

### Các tối ưu chi phí đã áp dụng

- **Reference script** đặt ở chính địa chỉ script *không datum* → không ai tiêu được, mọi tx chỉ tham chiếu (tx ~0.7KB thay vì ~5.5KB).
- **Withdraw-zero**: `spend` của mỗi vault chỉ kiểm tra có withdrawal (O(1)); logic chạy 1 lần ở `withdraw`.
- Batch **zip input/output theo thứ tự** thay vì `list.find` lồng nhau → O(n) thay vì O(n²).
- `int_to_ascii` tự viết thay cho `string.from_int` (dùng CBOR diagnostic, đắt hơn).
- Datum so sánh nguyên khối (1 phép so sánh `Data`) thay vì kiểm từng trường.

---

## 5. Giao diện

- **Cổng Khách hàng** (`/subscriber`): đăng ký, xem thẻ CIP-68 (số thẻ, hạng, số kỳ, số dư, đếm ngược), nạp thêm, hủy gói, tìm vault theo `Member #` để nạp hộ.
- **Bảng điều khiển Nhà cung cấp** (`/provider`): toàn bộ thuê bao phân loại **Còn hạn / Đến hạn (Đủ số dư) / Đến hạn (Thiếu số dư)** (có tính min-UTxO cho continuing output), thu lẻ & **Batch Collect** nhóm đủ số dư.
- Chống bấm đúp (khóa bằng `useRef`, khóa toàn bộ nút khi có tx đang chạy), thông báo lỗi thân thiện, link explorer khi thành công.
- Blockfrost key **chỉ ở server** (`/api/blockfrost` proxy, allowlist endpoint).

## 6. Hạn chế đã biết / trade-off

- `MAX_VALIDITY_WINDOW = 5'`: đủ an toàn với chu kỳ 10', nhưng tx phải được submit trong ~3' sau khi dựng.
- Ảnh tier dùng placeholder URL — thay bằng IPFS CID trong `utils.tier_image` và `protocol.tierImage` (2 nơi phải khớp; test parity sẽ báo nếu lệch).
- Provider được chọn là địa chỉ key-hash (cần chữ ký); nếu Provider là multisig/script cần đổi `signed_by`.
