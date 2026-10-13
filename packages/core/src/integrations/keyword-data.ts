import type { SecretRef } from "../secret-vault.js";

/** Search volumes from a keyword data vendor; paid per call, so the estimate is shown first. */
export interface KeywordData {
  volumes(input: {
    connection: SecretRef;
    keywords: string[];
    locale: string;
  }): Promise<{ keyword: string; volume: number; cpc?: number }[]>;
  estimateCents(input: { keywords: number }): number;
}
