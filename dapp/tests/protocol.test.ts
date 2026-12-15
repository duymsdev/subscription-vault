import { describe, expect, it } from "vitest";
import { serializeData } from "@meshsdk/core";
import { classify, counterDatum, feeForPeriod, minUtxo, refNameHex, tierOf, userNameHex, vaultDatum } from "../src/lib/vault/protocol";

describe("protocol (khớp on-chain)", () => {
  it("bảng phí & hạng", () => {
    expect([1, 2, 3, 5, 6, 99].map((k) => feeForPeriod(k))).toEqual([10e6, 10e6, 9e6, 9e6, 8e6, 8e6]);
    expect([2, 3, 6].map(tierOf)).toEqual(["Bronze", "Silver", "Gold"]);
  });

  it("tên token CIP-68", () => {
    expect(refNameHex(1)).toBe("000643b04d656d62657231");
    expect(userNameHex(42)).toBe("000de1404d656d6265723432");
  });

  it("datum CBOR trùng byte với test parity bên Aiken", () => {
    expect(serializeData(vaultDatum({ memberId: 12, periodsPaid: 3, nextCharge: 1_700_000_600_000 }) as any, "JSON")).toBe(
      "d8799fa7446e616d654a4d656d6265722023313245696d616765582c68747470733a2f2f706c616365686f6c642e636f2f353132783531322f706e673f746578743d53494c56455244746965724653696c766572496d656d6265725f69640c4c706572696f64735f706169640348646973636f756e740a4b6e6578745f6368617267651b0000018bcfee8fc001d8799f0c031b0000018bcfee8fc0ffff",
    );
    expect(serializeData(counterDatum(7) as any, "JSON")).toBe("d87a9f07ff");
  });

  it("phân loại trạng thái vault cho Dashboard (tính cả min-UTxO)", () => {
    const st = { memberId: 1, periodsPaid: 1, nextCharge: 1000 };
    const min = minUtxo();
    expect(classify(st, 50e6, 999, min).status).toBe("active");
    expect(classify(st, 50e6, 1000, min).status).toBe("due-funded");
    // đủ 10 ADA phí nhưng phần còn lại < min-UTxO → thiếu
    expect(classify(st, 10e6 + min - 1, 2000, min).status).toBe("due-underfunded");
    expect(classify(st, 10e6 + min, 2000, min).status).toBe("due-funded");
  });
});
