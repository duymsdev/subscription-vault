// Copy blueprint đã build (onchain/plutus.json) sang dapp để FE & CLI dùng chung.
import { copyFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
const src = fileURLToPath(new URL("../../onchain/plutus.json", import.meta.url));
const dst = fileURLToPath(new URL("../src/lib/vault/plutus.json", import.meta.url));
copyFileSync(src, dst);
console.log("blueprint synced ->", dst);
