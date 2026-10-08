import type { BotCharacter, BotComputerType, SystemStatus } from "@hush/contracts";

type BotIdentity = { character: BotCharacter; computerType: BotComputerType };

export type CloudBackend = SystemStatus["computers"]["cloud"];
export type ContainerBackend = SystemStatus["computers"]["container"];

export const CHARACTER_LABELS: Record<BotCharacter, string> = {
  hush: "Hush",
  lens: "Lens",
  scout: "Scout",
  patch: "Patch",
};

export const COMPUTER_LABELS: Record<BotComputerType, string> = {
  confidential: "Confidential",
  cloud: "Cloud",
  container: "Local container",
};

/** A few words on each computer card: who the place suits. */
export const COMPUTER_TAGLINES: Record<BotComputerType, string> = {
  confidential: "For private conversations",
  cloud: "For quick everyday tasks",
  container: "For work that stays here",
};

/** What the selected computer is good for and what it costs you, in plain lines. */
export type ComputerBrief = {
  bestFor: string;
  pros: string[];
  cons: string[];
};

/** What a cloud computer keeps between sessions, per backend; Confidential runs on the same. */
const CLOUD_FILES: Record<CloudBackend, string[]> = {
  e2b: ["Pauses and picks up where it left off."],
  daytona: ["Keeps its files between sessions."],
  none: [],
};

/**
 * The brief behind each computer type, per backend this server runs. The pips on the
 * cards summarise the same facts, so the two must change together. An owner's Cloud bots
 * share one computer, as do their Local container bots (files and sign-ins included, a
 * screen each); a Confidential bot keeps a cloud computer of its own. Lines wrap in a
 * narrow column and the form fits the desktop window, so every line must earn its height.
 */
export function computerBrief(
  type: BotComputerType,
  cloud: CloudBackend,
  container: ContainerBackend,
): ComputerBrief {
  if (type === "confidential") {
    return {
      bestFor: "Best for conversations you want kept private.",
      pros: [
        "Its model runs privately, inside hardware enclaves.",
        ...(cloud === "none" ? [] : ["A cloud computer of its own, shared with no other bot."]),
        ...CLOUD_FILES[cloud],
      ],
      cons: ["The cloud provider can see what its computer does."],
    };
  }
  if (type === "cloud") {
    return {
      bestFor: "Best for everyday tasks that should start right away.",
      pros: [
        "Ready in seconds.",
        ...CLOUD_FILES[cloud],
        ...(cloud === "none" ? [] : ["Shares files and sign-ins with all your cloud bots."]),
      ],
      cons: ["The cloud provider can see what the bot does."],
    };
  }
  const isolation: Record<ContainerBackend, string> = {
    docker: "Isolated in a container.",
    microsandbox: "Hardware-isolated in a VM.",
    none: "Isolated from everything else on this machine.",
  };
  return {
    bestFor: "Best for work that should stay on this machine.",
    pros: [
      "Runs on this machine, not a cloud provider’s.",
      isolation[container],
      ...(container === "none" ? [] : ["Keeps files and sign-ins for all your local bots."]),
    ],
    cons: ["Stops when this machine sleeps.", "Whoever runs this machine can look in."],
  };
}

/** Whether the model this bot runs on is connected: Confidential bots run only on the private one. */
export function botModelConnected(
  system: Pick<SystemStatus, "modelConnected" | "privateModelConnected"> | null,
  { computerType }: Pick<BotIdentity, "computerType">,
): boolean {
  if (!system) return false;
  return computerType === "confidential" ? system.privateModelConnected : system.modelConnected;
}

export function botArt({ character, computerType }: BotIdentity): string {
  const profile = computerType === "confidential" ? "confidential" : "open";
  return `/assets/bots/${character}-${profile}.png`;
}

export function botIdentityLabel({ character, computerType }: BotIdentity): string {
  return `${CHARACTER_LABELS[character]} · ${COMPUTER_LABELS[computerType]}`;
}
