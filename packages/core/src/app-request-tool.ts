import type { AppRequestBlock } from "@hush/contracts";
import { AppRequestInputSchema } from "@hush/contracts";
import type { AgentToolDef } from "./agent.js";

export const REQUEST_APP_TOOL = "request_app";

export function appRequestToolDefs(options: { enabled: boolean }): AgentToolDef[] {
  return options.enabled
    ? [
        {
          name: REQUEST_APP_TOOL,
          description:
            "Ask your owner to open the exact browser app needed for the current task. Name why it is needed now. Opening does not prove sign-in or grant permission to publish, send, schedule or spend. Browser sessions are shared by all this owner's bots. Never ask for credentials or personal details. Say in one line why before you present. Presenting ends the reply; continue only after the owner's next message. If they skip, work from available facts and manual drafts.",
          inputSchema: AppRequestInputSchema,
          endsTurn: true,
        },
      ]
    : [];
}

export function normalizeAppRequest(
  input: unknown,
): { ok: true; request: Pick<AppRequestBlock, "appId" | "reason"> } | { ok: false; error: string } {
  const parsed = AppRequestInputSchema.safeParse(input);
  return parsed.success
    ? { ok: true, request: parsed.data }
    : {
        ok: false,
        error:
          "Invalid app request. Supply only a catalog appId and a short reason; never a URL, credential, identity or owner response.",
      };
}
