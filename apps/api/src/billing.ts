import type { BillingProvider } from "@hush/core";
import { createLocalBillingProvider } from "@hush/core";

/** The billing provider named by HUSH_BILLING; unknown values fail at boot. */
export function resolveBillingProvider(env: NodeJS.ProcessEnv): BillingProvider {
  const mode = env.HUSH_BILLING ?? "";
  if (mode === "" || mode === "local") return createLocalBillingProvider();
  throw new Error(`Unknown HUSH_BILLING value "${mode}" (expected "local")`);
}
