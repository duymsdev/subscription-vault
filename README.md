# 🔐 Web3 Subscription Vault

> Đồ án cuối khóa **Building with Aiken** — Giao thức thu phí thuê bao định kỳ (*pull-payment*) & thẻ hội viên động **CIP-68** trên **Cardano Preprod**.
> Công nghệ: **Aiken v1.1.24 (Plutus V3)** · **MeshJS 1.9.2** · **Next.js 15**

| | |
|---|---|
| Nhà cung cấp | `addr_test1qrkq7hzu8k9uz5d6g2elewtkmlqwxd724xuwgpwqx5e4etvddn70v2635wlzjuajexmqj6nflz9qcqwv67dkf0tqsxhq3qay3j` |
| Script hash / Policy ID | `e7d3aba78ff23206398bdac8bc3a425e1e5af6ea8a7e45d6861080f1` |
| Vault address | [`addr_test1wrna82a83leryp3e30dv30p6gf0pukhka298u3wkscggpugkjuyus`](https://preprod.cexplorer.io/address/addr_test1wrna82a83leryp3e30dv30p6gf0pukhka298u3wkscggpugkjuyus) |
| Reference script | [`6a6f1cc466921530…`](https://preprod.cexplorer.io/tx/6a6f1cc4669215307a5ecdf7682ab807780a59d97a1bdf9dc8c1faa7f5012fc6)#0 (4970 bytes) |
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
npm run cli -- subscribe user1 80      # Member #5 (gói dùng để demo Cancel)
npm run cli -- cancel user1 5          # hủy gói #5
npm run cli -- status
```

Mọi lệnh tự ghi `docs/txlog.preprod.jsonl` (TxHash, fee, ExUnits) để điền bảng dưới.

---

## 4. Preprod TxHash

> Log gốc: [`docs/txlog.preprod.jsonl`](docs/txlog.preprod.jsonl) (CLI tự ghi sau khi tx được xác nhận).

| # | Giao dịch | TxHash | Fee (ADA) | Mem | Steps | Size (B) |
|---|---|---|---|---|---|---|
| 0 | Init counter (one-shot mint) | [`071df365a76e522d…`](https://preprod.cexplorer.io/tx/071df365a76e522db22e7fa1e4732d7466aa5b9367f5e10de3adc7092f5c0bcb) | 0.403677 | 102,222 | 36,024,262 | 5,420 |
| 0 | Deploy reference script | [`6a6f1cc466921530…`](https://preprod.cexplorer.io/tx/6a6f1cc4669215307a5ecdf7682ab807780a59d97a1bdf9dc8c1faa7f5012fc6) | 0.386205 | – | – | 5,140 |
| 0 | Register stake credential (publish) | [`38a32cd29dd98917…`](https://preprod.cexplorer.io/tx/38a32cd29dd9891738b58d8c5d954a080759167981eaeeeccc823cc01b5e6b49) | 0.392478 | 27,519 | 6,395,156 | 5,312 |
| 1 | **Subscribe** — Member #1 | [`bb742078639860e8…`](https://preprod.cexplorer.io/tx/bb742078639860e81cce8e11944d7902546ce44c424b4667c35e2523043e4363) | 0.306617 | 381,232 | 142,755,273 | 975 |
| 1 | Subscribe — Member #2 | [`1e67284823051a14…`](https://preprod.cexplorer.io/tx/1e67284823051a1475c8f96fc96957ff211112bc155cd7a0e741b208d3d2f4b8) | 0.306617 | 381,232 | 142,755,273 | 975 |
| 1 | Subscribe — Member #3 | [`c31143ac29abb465…`](https://preprod.cexplorer.io/tx/c31143ac29abb465141ce960cb5d76d7091b434ee31eadc517724b75b7f5dcef) | 0.306617 | 381,232 | 142,755,273 | 975 |
| 1 | Subscribe — Member #4 | [`2971fee9dbfae1dc…`](https://preprod.cexplorer.io/tx/2971fee9dbfae1dc47f50e2f3119bd05e04bc6fbc56007d4df1d1566d5235795) | 0.306617 | 381,232 | 142,755,273 | 975 |
| 1 | Subscribe — Member #5 | [`eca56e46f6fd94d8…`](https://preprod.cexplorer.io/tx/eca56e46f6fd94d80f82c24b29aad01b0ad25485e820f092142181c46f94b230) | 0.308431 | 401,738 | 150,278,038 | 977 |
| 2 | **TopUp** — user2 nạp hộ 20 ADA cho #1 | [`c2b86df2f0bf24a1…`](https://preprod.cexplorer.io/tx/c2b86df2f0bf24a1e05ec0ab8dfc0a5e900c497ece2bf97cb556a4d423983d6b) | 0.271470 | 156,643 | 56,529,939 | 612 |
| 3 | **Cancel** — hủy #5, đốt cặp (100)+(222) | [`556141de0a5e8d84…`](https://preprod.cexplorer.io/tx/556141de0a5e8d8420d45fd617ca68daef046e31adfc0822694eac957a74aa7e) | 0.267333 | 207,077 | 63,150,876 | 441 |
| 4 | **Charge đúng hạn** — #1 kỳ 2 (Bronze, 10 ADA) | [`c4487c3570b28dfb…`](https://preprod.cexplorer.io/tx/c4487c3570b28dfb7c48cd380cc296929bff79ba1aba80c4091a8c951bde6144) | 0.293813 | 364,385 | 129,384,621 | 728 |
| 4 | **Charge đúng hạn — chạm mốc thăng hạng**: #1 kỳ 3 → **Silver** (9 ADA) | [`b709ca14315f0233…`](https://preprod.cexplorer.io/tx/b709ca14315f023316b5211b9235efd01ce6d0c30de7a3388f9e968c6b1f6637) | 0.293813 | 364,385 | 129,384,621 | 728 |
| 5 | **Charge quá hạn** — #1 kỳ 4, trễ ~47 phút (≈ 4 chu kỳ) nhưng chỉ thu 1 kỳ 9 ADA | [`cd9584a9f0a2b025…`](https://preprod.cexplorer.io/tx/cd9584a9f0a2b025dd51e9510499fe612ca1d7a84f152b2a2d790a96826bd1b9) | 0.294244 | 368,579 | 132,010,098 | 728 |
| 6 | **Batch Collect 3 gói** (#2, #3, #4 — kỳ 2, Bronze, tổng 30 ADA) | [`288f58749cad4a81…`](https://preprod.cexplorer.io/tx/288f58749cad4a8187fca04deeceb6f334c07e5389a74913d54b3d494cb46e08) | 0.362622 | 845,270 | 301,004,990 | 1,380 |
| 6 | **Batch Collect 3 gói** (#2, #3, #4 — kỳ 3 → Silver, tổng 27 ADA) | [`73acda82e7afb67a…`](https://preprod.cexplorer.io/tx/73acda82e7afb67adf2ca17737915f109e56405e8bf4e581c4a262a458eba5de) | 0.362191 | 841,076 | 298,379,513 | 1,380 |

**So sánh Charge lẻ vs Batch (đo thật trên Preprod):** thu lẻ 1 vault tốn **0.2938 ADA**; Batch 3 vault tốn **0.3626 ADA** (≈ **0.121 ADA/vault**), tức rẻ hơn **~59%** mỗi vault. Ba lần thu lẻ cho 3 gói sẽ tốn ~0.881 ADA.

### Thống kê phí ước lượng offline (để so sánh khả năng mở rộng)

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
