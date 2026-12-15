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
