/**
 * Proxy Blockfrost phía server: giữ BLOCKFROST_PROJECT_ID bí mật (không lộ ra
 * bundle JS). Chỉ cho phép các endpoint MeshJS cần → tránh thành open proxy.
 * Lưu ý: `scripts/` bắt buộc — địa chỉ vault chứa UTxO reference script, MeshJS
 * gọi scripts/{hash} để resolve; nếu bị chặn, fetchAddressUTxOs âm thầm trả [].
 */
import { NextRequest } from "next/server";

const BASE = "https://cardano-preprod.blockfrost.io/api/v0";
const ALLOWED = [/^addresses\//, /^scripts\//, /^txs\//, /^tx\/submit$/, /^utils\/txs\/evaluate/, /^epochs\//, /^blocks\//, /^assets\//];

async function forward(req: NextRequest, path: string[]) {
  const sub = path.join("/");
  if (!ALLOWED.some((r) => r.test(sub))) return new Response("Forbidden", { status: 403 });
  const key = process.env.BLOCKFROST_PROJECT_ID;
  if (!key) return new Response("BLOCKFROST_PROJECT_ID chưa cấu hình", { status: 500 });
  const url = `${BASE}/${sub}${req.nextUrl.search}`;
  const init: RequestInit = {
    method: req.method,
    headers: {
      project_id: key,
      ...(req.headers.get("content-type") ? { "content-type": req.headers.get("content-type")! } : {}),
    },
    body: req.method === "POST" ? await req.arrayBuffer() : undefined,
    cache: "no-store",
  };
  const res = await fetch(url, init);
  return new Response(res.body, { status: res.status, headers: { "content-type": res.headers.get("content-type") ?? "application/json" } });
}

type Ctx = { params: Promise<{ path: string[] }> };
export async function GET(req: NextRequest, ctx: Ctx) {
  return forward(req, (await ctx.params).path);
}
export async function POST(req: NextRequest, ctx: Ctx) {
  return forward(req, (await ctx.params).path);
}
