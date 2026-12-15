# 🔐 Web3 Subscription Vault

> Đồ án cuối khóa **Building with Aiken** — Giao thức thu phí thuê bao định kỳ (*pull-payment*) & thẻ hội viên động **CIP-68** trên **Cardano Preprod**.
> Công nghệ: **Aiken v1.1.24 (Plutus V3)** · **MeshJS 1.9.2** · **Next.js 15**

| | |
|---|---|
| Nhà cung cấp | `addr_test1qrkq7hzu8k9uz5d6g2elewtkmlqwxd724xuwgpwqx5e4etvddn70v2635wlzjuajexmqj6nflz9qcqwv67dkf0tqsxhq3qay3j` |
| Script hash / Policy ID | `49609f6023815b44763dfff08aa5dc7a5fa28be9983d5e76a2d13c8f` |
| Vault address | [`addr_test1wpykp8mqywq4k3rk8hllpz49m3a9lg5taxvr6hnk5tgnercdutj9l`](https://preprod.cexplorer.io/address/addr_test1wpykp8mqywq4k3rk8hllpz49m3a9lg5taxvr6hnk5tgnercdutj9l) |
| Reference script | [`1761ada28eb75f34…`](https://preprod.cexplorer.io/tx/1761ada28eb75f34bfda1f8416802b03391d1c36eab671bc5208c1704f8ab441)#0 (4977 bytes) |
| Chu kỳ / Phí gốc | 10 phút (`600_000` ms) / 10 ADA (`10_000_000` lovelace) |

---

## 1. Kiến trúc

```mermaid
flowchart LR
  subgraph User["Người dùng (ví CIP-30)"]
    U222["User NFT (222) Member #N"]
  end
  subgraph Script["subscription_vault (1 script hash)"]
    C["Counter UTxO<br/>datum: next_id"]
    V["Vault UTxO<br/>ADA trả trước + (100) Member #N<br/>datum CIP-68"]
    RS["Reference script<br/>(không datum → vĩnh viễn)"]
    W["Reward account<br/>(withdraw-zero)"]
  end
  P["Provider"]
  User -- "Subscribe: phí kỳ 1" --> P
  User -- "Subscribe / TopUp" --> V
  C -- "next_id + 1" --> C
  V -- "Charge / Batch: 10·9·8 ADA" --> P
  V -- "Cancel: burn 100+222, rút hết ADA" --> User
  W -. "kiểm tra 1 lần cho cả lô" .-> V
```

**Vòng đời một Vault**

```mermaid
stateDiagram-v2
  [*] --> Active: Subscribe (paid=1, next=lower+10')
  Active --> Due: now ≥ next_charge
  Due --> Active: Charge / Batch (paid+1, next=upper+10', phí theo hạng)
  Active --> Active: TopUp (datum giữ nguyên)
  Due --> Due: TopUp
  Active --> [*]: Cancel (burn 100+222)
  Due --> [*]: Cancel
  note right of Due
    Đủ số dư: lovelace - fee ≥ min-UTxO
    Thiếu số dư: chờ TopUp
  end note
```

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

### Threat model (tự audit)

| # | Vector tấn công | Ai tấn công | Cách chặn | Test |
|---|---|---|---|---|
| T1 | Thu sớm trước hạn | Provider | `lower_bound ≥ next_charge` | `charge_fail_early`, `prop_charge_early_always_rejected` |
| T2 | Thu sai giá / thu thừa | Provider | phí tính on-chain theo kỳ `k`, so lovelace chính xác | `charge_fail_wrong_price`, `prop_charge_wrong_amount_rejected` |
| T3 | Truy thu nhiều kỳ khi thu trễ | Provider | `periods_paid' = periods_paid + 1` (datum dựng lại) | `prop_charge_backfill_rejected` |
| T4 | Kéo hạn kế tiếp về sớm | Provider | `next' = upper_bound + period`, window ≤ 5' | `charge_fail_next_deadline_from_old_due` |
| T5 | Double Satisfaction (2 vault, 1 output trả Provider) | Provider | Charge lẻ: đúng 1 script input; Batch: zip input↔output, payout ≥ tổng | `charge_fail_double_satisfaction`, `batch_fail_*` |
| T6 | Đẩy hạn thu đầu tiên ra xa | User | `next = lower_bound + period`, window ≤ 5' | `prop_subscribe_push_deadline_rejected` |
| T7 | Tự gán hạng Gold / sửa metadata | User, Provider | datum output phải **bằng đúng** `vault_datum(...)` | `subscribe_fail_fake_gold_tier`, `charge_fail_tamper_metadata` |
| T8 | Hủy gói bằng thẻ giả / thẻ người khác | User | phải burn đúng (100)+(222) của `member_id` trong datum, cùng policy | `cancel_fail_with_fake_card`, `cancel_fail_with_other_members_card` |
| T9 | Đốt lẻ (222) làm vault mồ côi | User | `Burn` chỉ cho phép theo cặp cùng thân tên | `burn_fail_orphan_user_nft` |
| T10 | Chiếm/khóa Counter, trùng số thứ tự | Bất kỳ | counter one-shot; chỉ tiêu được khi mint `Subscribe`; value & address giữ nguyên, không reference script | `counter_spend_fail_without_subscribe`, `subscribe_fail_drain_counter`, `subscribe_fail_counter_with_reference_script` |
| T11 | Token rác / phình UTxO vault | Bất kỳ | vault chỉ chứa ADA + đúng 1 NFT, không reference script | `subscribe_fail_junk_token_in_vault`, `topup_fail_junk_token` |
| T12 | Vault giả (chép datum, không NFT) | Bất kỳ | mọi đường spend đều kiểm Reference NFT trong input | `topup_fail_fake_vault_without_nft` |
| T13 | Hủy đăng ký stake → vô hiệu Batch, lấy deposit | Bất kỳ | `publish` chỉ chấp nhận `RegisterCredential` | `publish_unregister_fail` |

Hạn chế đã biết: Counter là **1 UTxO toàn cục** → mỗi block chỉ có 1 Subscribe (contention). Chấp nhận được với quy mô demo; mở rộng bằng nhiều counter shard.

## 2. Kiểm thử

### On-chain — `aiken check`

```bash
cd onchain
aiken check        # 71 tests: 63 unit (mocktail) + 8 property-based (fuzz, 100 mẫu/test)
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
| Audit | | vault giả (chép datum, không NFT) dùng chung output TopUp, gắn reference script phình Counter |

**Property-based (aiken-lang/fuzz)** — mỗi test chạy 100 mẫu ngẫu nhiên:

| Property | Nội dung |
|---|---|
| `prop_charge_valid_any_tier_any_delay` | mọi số kỳ 1–60, mọi độ trễ 0–30 ngày: thu đúng 1 kỳ, đúng giá → luôn hợp lệ |
| `prop_charge_early_always_rejected` | thu sớm 1 ms đến 30 ngày → **luôn bị chặn** |
| `prop_charge_wrong_amount_rejected` | mọi số tiền ≠ mức phí đúng (thừa hoặc thiếu) → **luôn bị chặn** |
| `prop_charge_backfill_rejected` | ghi nhận 2–20 kỳ trong 1 lần thu (truy thu) → **luôn bị chặn** |
| `prop_subscribe_push_deadline_rejected` | đẩy hạn đầu tiên trễ thêm 1 ms – 11 ngày → **luôn bị chặn** |
| `prop_batch_random_lot` | lô 1–6 vault, mỗi vault hạng ngẫu nhiên → tổng phí khớp, tx hợp lệ |
| `prop_fee_monotonic` | phí ∈ {8, 9, 10} ADA và không tăng theo kỳ |
| `prop_token_names_unique` | tên token đơn ánh theo số thứ tự |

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

### Kịch bản tạo đủ TxHash nộp bài (v2)

```bash
npm run cli -- subscribe user1 80          # Member #1
npm run cli -- subscribe user2 80          # Member #2
npm run cli -- subscribe user1 80          # Member #3
npm run cli -- subscribe user2 80          # Member #4
npm run cli -- subscribe user1 30          # Member #5 (để demo Cancel)
npm run cli -- topup user2 1 20            # user2 nạp hộ cho #1
npm run cli -- cancel user1 5              # hủy #5, đốt cặp thẻ
npm run cli -- subscribe-many provider 10 40   # Member #6..#15 (lô lớn cho Batch)
# đợi tới hạn của #1 (xem `status`)
npm run cli -- charge 1                    # kỳ 2 (Bronze, 10 ADA) — đúng hạn
npm run cli -- batch 2,3,4                 # Batch Collect ĐÚNG 3 gói
# đợi tới hạn mới của #1 (~13')
npm run cli -- charge 1                    # kỳ 3 → lên SILVER (9 ADA)  ← mốc thăng hạng
npm run cli -- batch                       # Batch lô lớn: mọi gói due-funded (#2-#4 Silver + #6-#15 Bronze = 13 gói, 2 hạng)
# đợi quá hạn mới của #1 thêm ≥ 10' (bỏ lỡ ≥ 1 chu kỳ)
npm run cli -- charge 1                    # thu trễ: chỉ 1 kỳ, hạn trượt theo thời điểm thu
npm run cli -- status
```

Mọi lệnh tự ghi `docs/txlog.preprod.jsonl` (TxHash, fee, ExUnits) để điền bảng dưới.

---

## 4. Preprod TxHash

### v2 (contract hiện tại)

> Script `49609f6023815b44763dfff08aa5dc7a5fa28be9983d5e76a2d13c8f` · log gốc [`docs/txlog.preprod.jsonl`](docs/txlog.preprod.jsonl) (CLI tự ghi sau khi tx được xác nhận).

| # | Giao dịch | TxHash | Fee (ADA) | Mem | Steps | Size (B) |
|---|---|---|---|---|---|---|
| 0 | Init counter (one-shot mint) | [`3ce406a4a236f573…`](https://preprod.cexplorer.io/tx/3ce406a4a236f573abef394441e5d1ac76a1bef204d0d044116e53ead9b40726) | 0.403809 | 102,222 | 36,024,262 | 5,419 |
| 0 | Deploy reference script | [`1761ada28eb75f34…`](https://preprod.cexplorer.io/tx/1761ada28eb75f34bfda1f8416802b03391d1c36eab671bc5208c1704f8ab441) | 0.386513 | – | – | 5,147 |
| 0 | Register stake credential (publish) | [`5fb96142791d7376…`](https://preprod.cexplorer.io/tx/5fb96142791d7376aad5c1608aa61a571e473ed30ca561eb60cb8887b9e16528) | 0.392807 | 27,819 | 6,443,156 | 5,315 |
| 1 | **Subscribe** — Member #1 | [`1151140c399d2bc8…`](https://preprod.cexplorer.io/tx/1151140c399d2bc89e8eddfcdc817cbe0e97d32f73ff404e73f53342d7580b01) | 0.307122 | 384,126 | 144,765,305 | 977 |
| 1 | Subscribe — Member #2 | [`ae7002f2d1ac5a2b…`](https://preprod.cexplorer.io/tx/ae7002f2d1ac5a2b7ed5e9239b1067247b74e331a5ca6554b69ce36a5991ef8b) | 0.310290 | 384,126 | 144,765,305 | 1,049 |
| 1 | Subscribe — Member #3 | [`cb305d392d12dc8d…`](https://preprod.cexplorer.io/tx/cb305d392d12dc8df20a501d6a67daa9ea1da317cd9663ab398ac25da0e44868) | 0.308848 | 404,632 | 152,288,070 | 977 |
| 1 | Subscribe — Member #4 | [`a2300a2433e8893e…`](https://preprod.cexplorer.io/tx/a2300a2433e8893e0a5814084779c7215f81bb3f4dd172fa00e935f0535a16fa) | 0.308848 | 404,632 | 152,288,070 | 977 |
| 1 | Subscribe — Member #5 | [`37d9e78af70111e5…`](https://preprod.cexplorer.io/tx/37d9e78af70111e5ca0158360852bb0ce09e86cd6aff8e4299dec65fcaf00644) | 0.307122 | 384,126 | 144,765,305 | 977 |
| 1 | Subscribe — Member #6 | [`c768e691324f41bb…`](https://preprod.cexplorer.io/tx/c768e691324f41bb0c603d29ef220475e367130fc57b05efbfc5cce7ab3a9fa8) | 0.310623 | 425,738 | 157,583,615 | 981 |
| 1 | Subscribe — Member #7 | [`6a73d63e67d182a8…`](https://preprod.cexplorer.io/tx/6a73d63e67d182a8b75670f2ac040f517f2e8acf55f38b7b21a1bcbbde84e429) | 0.310623 | 425,738 | 157,583,615 | 981 |
| 1 | Subscribe — Member #8 | [`9b09902ca6d4c6d0…`](https://preprod.cexplorer.io/tx/9b09902ca6d4c6d0351bac16b90ddb03b7876ccd1c18c638d883bd581d716a3b) | 0.310623 | 425,738 | 157,583,615 | 981 |
| 1 | Subscribe — Member #9 | [`cdaf38c912f75cd9…`](https://preprod.cexplorer.io/tx/cdaf38c912f75cd9c3860675db5949c83af231df4d3d4cccd696ae82d5276b3c) | 0.310623 | 425,738 | 157,583,615 | 981 |
| 1 | Subscribe — Member #10 | [`1bbcbf0b380cef64…`](https://preprod.cexplorer.io/tx/1bbcbf0b380cef645796b2b057b7f9fb7377459564a915dd9559b1afd4cd4af4) | 0.311653 | 435,662 | 160,866,995 | 986 |
| 1 | Subscribe — Member #11 | [`56f9ced874421a83…`](https://preprod.cexplorer.io/tx/56f9ced874421a837a1708af5a169c2efb464f191a062f6e52ec08f5d3fdb8ca) | 0.311653 | 435,662 | 160,866,995 | 986 |
| 1 | Subscribe — Member #12 | [`009fc846b0d17469…`](https://preprod.cexplorer.io/tx/009fc846b0d17469c783a71937907aeec8a3d21d06ae8039a4032cba3ce0e9df) | 0.311653 | 435,662 | 160,866,995 | 986 |
| 1 | Subscribe — Member #13 | [`b50bcaee21585bbb…`](https://preprod.cexplorer.io/tx/b50bcaee21585bbb3189966cfec50463cedb60ec4b4c1056ee1d5d7a64cb3745) | 0.311653 | 435,662 | 160,866,995 | 986 |
| 1 | Subscribe — Member #14 | [`788c6f050f137d0b…`](https://preprod.cexplorer.io/tx/788c6f050f137d0ba522ea267ccfd6cdf6a58332edc3af06d6cc393be4597e4b) | 0.311653 | 435,662 | 160,866,995 | 986 |
| 1 | Subscribe — Member #15 | [`babda00e4a0e48e7…`](https://preprod.cexplorer.io/tx/babda00e4a0e48e79b26f3c0810ca48891db141267d430c505dab96ae4ecc53c) | 0.311653 | 435,662 | 160,866,995 | 986 |
| 2 | **TopUp** — user2 nạp hộ 20 ADA cho #1 | [`8a4955aba6e3c48a…`](https://preprod.cexplorer.io/tx/8a4955aba6e3c48ad4e4d10d2c533b94b6e732ff0127c96543f1daa2fc590724) | 0.274299 | 190,727 | 67,041,979 | 612 |
| 3 | **Cancel** — hủy #5, đốt cặp (100)+(222), rút hết ADA | [`ba999631e90ef004…`](https://preprod.cexplorer.io/tx/ba999631e90ef00443ac333aa3932b3ff322ac9ddfcfac71b319f29b63908d52) | 0.268120 | 215,591 | 65,796,643 | 441 |
| 4 | **Charge đúng hạn** — #1 kỳ 2 (Bronze, 10 ADA) | [`bd3de4ed2394c8cb…`](https://preprod.cexplorer.io/tx/bd3de4ed2394c8cb7841d507347f58b150c087722ed716dc15ec785faf1e9f12) | 0.292641 | 348,651 | 124,267,980 | 728 |
| 4 | **Charge đúng hạn — chạm mốc thăng hạng**: #1 kỳ 3 → **Silver** (9 ADA) | [`647bb59ee056ba34…`](https://preprod.cexplorer.io/tx/647bb59ee056ba3469e834b19681f03f4c335fee600faa391ea6c9d5f9f36505) | 0.292641 | 348,651 | 124,267,980 | 728 |
| 5 | **Charge quá hạn** — #1 kỳ 4, trễ 705 s (> 1 chu kỳ 600 s) nhưng chỉ thu **1 kỳ** 9 ADA | [`996f6b4b6a9296dd…`](https://preprod.cexplorer.io/tx/996f6b4b6a9296ddd60c3d63100e29f7a9eae64502f48708b4b116036b79bed4) | 0.293073 | 352,845 | 126,893,457 | 728 |
| 6 | **Batch Collect đúng 3 gói** (#2, #3, #4 — kỳ 2 Bronze, tổng 30 ADA) | [`dc540df4018d6ba3…`](https://preprod.cexplorer.io/tx/dc540df4018d6ba3907e18f389533ef3b7c82ffb3ed6294ca03c47888359e88b) | 0.355964 | 762,128 | 273,739,160 | 1,380 |
| 6 | **Batch Collect lô lớn 13 gói, 2 hạng** (#2–#4 Silver 9 ADA + #6–#15 Bronze 10 ADA = 127 ADA) | [`3c31638407aeb28a…`](https://preprod.cexplorer.io/tx/3c31638407aeb28a3e29ee2c35212d455fdbbd9ad416a48a8c94f2f6b4582d14) | 0.707945 | 3,303,490 | 1,272,689,158 | 4,410 |
| 6 | **Batch Collect 15 gói ký từ web bằng Eternl** (14 gói Silver 9 ADA + #17 Bronze 10 ADA = 136 ADA; #6–#15 lên Silver) | [`355bdd003f409142…`](https://preprod.cexplorer.io/tx/355bdd003f4091428051639646943df0296351044a919c9470faa44c986cbba7) | 0.781517 | 3,811,278 | 1,472,566,469 | 5,121 |

**So sánh trên Preprod (số liệu thật):**

| Cách thu | Số gói | Fee tx (ADA) | Fee / gói (ADA) | Mem (% max 14M) | Steps (% max 10B) | Size |
|---|---|---|---|---|---|---|
| Charge lẻ | 1 | 0.2926 | 0.2926 | 2.5% | 1.2% | 728 B |
| Batch | 3 | 0.3560 | 0.1187 | 5.4% | 2.7% | 1380 B |
| Batch | 13 | 0.7079 | **0.0545** | 23.6% | 12.7% | 4,410 B |
| Batch (web) | 15 | 0.7815 | **0.0521** | 27.2% | 14.7% | 5,121 B |

Lô 15 gói: phí mỗi gói rẻ hơn thu lẻ **5.6 lần**, dùng 27% ngân sách mem của 1 tx. Chi phí `spend` tăng dần theo vị trí input nên mem tăng nhanh hơn tuyến tính: ước tính tối đa khoảng 40 gói/tx, web giới hạn 30 gói cho an toàn.


### v1 (contract trước audit, script `e7d3aba7…`, commit `81c1dde`)

> Log gốc: [`docs/txlog.preprod.v1.jsonl`](docs/txlog.preprod.v1.jsonl), deployment: [`docs/deployment.v1.json`](docs/deployment.v1.json).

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

Số liệu từ `npm test` (Scalus evaluator, dùng reference script). Cột *v1* là trước tối ưu, *v2* là contract hiện tại:

| Giao dịch | Fee v1 → v2 (ADA) | Mem v1 → v2 | Steps v1 → v2 |
|---|---|---|---|
| Subscribe | 0.308 → 0.309 | 401,738 → 404,632 | 150.3M → 152.3M |
| TopUp | 0.271 → 0.275 | 156,643 → 194,921 | 56.5M → 69.7M |
| Charge (1 vault) | 0.294 → 0.292 | 364,385 → 348,651 (−4%) | 129.4M → 124.3M |
| Cancel | 0.268 → 0.269 | 211,271 → 219,785 | 65.8M → 68.4M |
| **Batch 3 vault** | 0.363 → **0.356** | 849,464 → **762,128 (−10%)** | 303.6M → **273.7M (−10%)** |

TopUp/Subscribe/Cancel tăng nhẹ vì thêm kiểm tra phòng thủ (T10, T12) — chấp nhận đánh đổi vài nghìn mem lấy an toàn.

**Khả năng mở rộng của Batch Collect (withdraw-zero, v2):**

| Số vault | Fee (ADA) | Fee / vault | Mem (% max tx) | Steps (% max tx) | Size (B) |
|---|---|---|---|---|---|
| 1 | 0.292 | 0.292 | 2.3% | 1.1% | 774 |
| 3 | 0.356 | 0.119 | 5.4% | 2.7% | 1,376 |
| 5 | 0.422 | 0.084 | 8.8% | 4.5% | 1,978 |
| 10 | 0.595 | 0.059 | 17.6% | 9.3% | 3,492 |
| 14 | 0.743 | 0.053 | 25.4% | 13.7% | 4,708 |

Chi phí tăng **tuyến tính** (~0.036 ADA & ~270k mem mỗi vault thêm); ở lô 14, phí/vault rẻ hơn **~5.5 lần** so với thu lẻ.
Ước tính trần ~50 vault/tx (mem 14M); UI giới hạn 30 vault/batch (~55% mem, ~10KB < 16KB).

### Các tối ưu chi phí đã áp dụng

- **Reference script** đặt ở chính địa chỉ script *không datum* → không ai tiêu được, mọi tx chỉ tham chiếu (tx ~0.7KB thay vì ~5.5KB).
- **Withdraw-zero**: `spend` của mỗi vault chỉ kiểm tra có withdrawal (O(1)); logic chạy 1 lần ở `withdraw`.
- Batch **zip input/output theo thứ tự** thay vì `list.find` lồng nhau → O(n) thay vì O(n²).
- `int_to_ascii` tự viết thay cho `string.from_int` (dùng CBOR diagnostic, đắt hơn).
- Datum so sánh nguyên khối (1 phép so sánh `Data`) thay vì kiểm từng trường.
- **Decode datum lười (v2)**: `spend` nhận `Option<Data>` thay vì `Option<SubDatum>`, chỉ đọc `extra` (3 số nguyên) bằng `builtin.unconstr_fields` thay vì cast cả metadata 7 cặp; đường `BatchCharge` không decode gì cả.

---

## 5. Giao diện

- **Cổng Khách hàng** (`/subscriber`): đăng ký, xem thẻ CIP-68 (số thẻ, hạng, số kỳ, số dư, đếm ngược), nạp thêm, hủy gói, tìm vault theo `Member #` để nạp hộ.
- **Bảng điều khiển Nhà cung cấp** (`/provider`): toàn bộ thuê bao phân loại **Còn hạn / Đến hạn (Đủ số dư) / Đến hạn (Thiếu số dư)** (có tính min-UTxO cho continuing output), thu lẻ & **Batch Collect** nhóm đủ số dư.
- Chống bấm đúp (khóa bằng `useRef`, khóa toàn bộ nút khi có tx đang chạy), thông báo lỗi thân thiện, link explorer khi thành công.
- Blockfrost key **chỉ ở server** (`/api/blockfrost` proxy, allowlist endpoint).

### Ảnh chụp trên Preprod (ví Eternl, CIP-30)

**Cổng Khách hàng** — thẻ CIP-68 hiện hạng, số kỳ đã trả, số dư Vault và phí kỳ tới.

![Cổng Khách hàng với thẻ Member #3 hạng Silver](docs/images/subscriber-portal.png)

**Đăng ký thành công từ web** — nhận thẻ Member #17, hiện link TxHash; bên dưới là ô tìm Vault để nạp hộ.

![Đăng ký thành công, nhận thẻ Member #17](docs/images/subscribe-success.png)

**Bảng điều khiển Nhà cung cấp** — phân loại thuê bao theo hạn và số dư, nút Batch Collect gom các gói đến hạn.

![Bảng điều khiển Nhà cung cấp với 15 thuê bao](docs/images/provider-dashboard.png)

**Lọc "Còn hạn"** — ví không phải Provider chỉ xem được, các nút thu phí bị khóa.

![Lọc thuê bao còn hạn, nút thu phí bị khóa](docs/images/provider-filter-active.png)

**Batch Collect 15 gói từ web** — Provider ký một giao dịch, thu 136 ADA; cả 15 gói chuyển về "Còn hạn".

![Batch Collect 15 gói thành công](docs/images/batch-collect-success.png)

| Thông tin tx Batch Collect | Giá trị |
|---|---|
| TxHash | [`355bdd003f4091428051639646943df0296351044a919c9470faa44c986cbba7`](https://preprod.cexplorer.io/tx/355bdd003f4091428051639646943df0296351044a919c9470faa44c986cbba7) |
| Fee | 0.781517 ADA |
| ExUnits | Mem 3,811,278 · Steps 1,472,566,469 |
| Kích thước tx | 5,121 B |

**Giao dịch ký từ web bằng Eternl:**

| Giao dịch | TxHash |
|---|---|
| Subscribe — Member #16 | [`9d74e65c93b82d74…`](https://preprod.cexplorer.io/tx/9d74e65c93b82d745cfa333a54a792a14c66d97dc5f0b5b7971e0a217c47b519) |
| Cancel — hủy #16, đốt cặp thẻ | [`89ff09cb5c0a66fe…`](https://preprod.cexplorer.io/tx/89ff09cb5c0a66feda853299d9e07d88818c6366f011cc69d879f3d4f362e50a) |
| Subscribe — Member #17 | [`6216c4006cebba4e…`](https://preprod.cexplorer.io/tx/6216c4006cebba4eb48f4213a466d5e9f17b9836fa88baeed0c7f4d0c3ffb577) |
| Batch Collect — 15 gói, 136 ADA | [`355bdd003f409142…`](https://preprod.cexplorer.io/tx/355bdd003f4091428051639646943df0296351044a919c9470faa44c986cbba7) |

## 6. Hạn chế đã biết / trade-off

- `MAX_VALIDITY_WINDOW = 5'`: đủ an toàn với chu kỳ 10', nhưng tx phải được submit trong ~3' sau khi dựng.
- Ảnh tier dùng placeholder URL — thay bằng IPFS CID trong `utils.tier_image` và `protocol.tierImage` (2 nơi phải khớp; test parity sẽ báo nếu lệch).
- Provider được chọn là địa chỉ key-hash (cần chữ ký); nếu Provider là multisig/script cần đổi `signed_by`.
