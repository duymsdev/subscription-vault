"use client";
/** Kết nối ví CIP-30 (Eternl, Lace, Nami...) qua BrowserWallet của MeshJS. */
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { BrowserWallet, type UTxO } from "@meshsdk/core";
import type { WalletCtx } from "@/lib/vault/tx";

interface WalletState {
  available: { name: string; icon: string; id: string }[];
  wallet: BrowserWallet | null;
  address: string | null;
  utxos: UTxO[];
  error: string | null;
  connect: (id: string) => Promise<void>;
  disconnect: () => void;
  refresh: () => Promise<void>;
  walletCtx: () => Promise<WalletCtx>;
}

const Ctx = createContext<WalletState | null>(null);
export const useWallet = () => {
  const c = useContext(Ctx);
  if (!c) throw new Error("useWallet ngoài WalletProvider");
  return c;
};

export function WalletProvider({ children }: { children: ReactNode }) {
  const [available, setAvailable] = useState<WalletState["available"]>([]);
  const [wallet, setWallet] = useState<BrowserWallet | null>(null);
  const [address, setAddress] = useState<string | null>(null);
  const [utxos, setUtxos] = useState<UTxO[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    BrowserWallet.getAvailableWallets().then((ws) => setAvailable(ws as any));
  }, []);

  const refresh = useCallback(async () => {
    if (!wallet) return;
    setUtxos(await wallet.getUtxos());
  }, [wallet]);

  const connect = useCallback(async (id: string) => {
    setError(null);
    try {
      const w = await BrowserWallet.enable(id);
      if ((await w.getNetworkId()) !== 0) {
        setError("Ví đang ở Mainnet — hãy chuyển sang Preprod.");
        return;
      }
      setWallet(w);
      setAddress(await w.getChangeAddress());
      setUtxos(await w.getUtxos());
      localStorage.setItem("wallet", id);
    } catch (e: any) {
      setError(e?.message ?? String(e));
    }
  }, []);

  useEffect(() => {
    const last = localStorage.getItem("wallet");
    if (last) void connect(last);
  }, [connect]);

  const disconnect = () => {
    setWallet(null);
    setAddress(null);
    setUtxos([]);
    localStorage.removeItem("wallet");
  };

  const walletCtx = useCallback(async (): Promise<WalletCtx> => {
    if (!wallet) throw new Error("Chưa kết nối ví");
    const [addr, us, cols] = await Promise.all([wallet.getChangeAddress(), wallet.getUtxos(), wallet.getCollateral()]);
    return { address: addr, utxos: us, collateral: cols[0] };
  }, [wallet]);

  return (
    <Ctx.Provider value={{ available, wallet, address, utxos, error, connect, disconnect, refresh, walletCtx }}>
      {children}
    </Ctx.Provider>
  );
}

export function WalletButton() {
  const { available, address, connect, disconnect, error } = useWallet();
  if (address)
    return (
      <div className="wallet">
        <span className="mono">{address.slice(0, 14)}…{address.slice(-6)}</span>
        <button className="ghost" onClick={disconnect}>Ngắt</button>
      </div>
    );
  return (
    <div className="wallet">
      {available.length === 0 && <span className="muted">Không thấy ví CIP-30 nào</span>}
      {available.map((w) => (
        <button key={w.id} onClick={() => connect(w.id)}>
          <img src={w.icon} alt="" width={16} height={16} /> {w.name}
        </button>
      ))}
      {error && <span className="err">{error}</span>}
    </div>
  );
}
