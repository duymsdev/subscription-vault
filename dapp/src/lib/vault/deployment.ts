import type { RefScript } from "./tx";

/** Sinh ra bởi `npm run cli -- setup`, lưu ở src/config/deployment.json. */
export interface Deployment {
  network: "preprod";
  seedTxHash: string;
  seedIndex: number;
  providerAddress: string;
  scriptHash: string;
  scriptAddress: string;
  rewardAddress: string;
  refScript: RefScript;
}
