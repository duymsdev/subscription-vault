"use client";
import { useCallback, useEffect, useState } from "react";
import { getClient } from "@/lib/vault/client";
import { fetchVaults, type VaultUtxo } from "@/lib/vault/tx";

export function useVaults(pollMs = 20_000) {
  const [vaults, setVaults] = useState<VaultUtxo[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const reload = useCallback(async () => {
    try {
      // MeshJS trả [] khi Blockfrost lỗi → kiểm tra sức khỏe trước để không hiện
      // "0 thuê bao" sai sự thật.
      const health = await fetch("/api/blockfrost/blocks/latest", { cache: "no-store" });
      if (!health.ok)
        throw new Error(
          health.status === 500
            ? "Server chưa cấu hình BLOCKFROST_PROJECT_ID (.env.local) — hãy thêm rồi chạy lại npm run dev."
            : `Không kết nối được Blockfrost (HTTP ${health.status}).`,
        );
      setVaults(await fetchVaults(getClient().ctx));
      setError(null);
    } catch (e: any) {
      setError(e?.message ?? String(e));
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    void reload();
    const id = setInterval(reload, pollMs);
    return () => clearInterval(id);
  }, [reload, pollMs]);
  return { vaults, loading, error, reload };
}
