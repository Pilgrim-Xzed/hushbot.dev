/** Only opaque local IDs and a SHA-256 mailbox handle are persisted. */
export interface AgentMailBinding {
  workspaceId: string;
  mailboxId: string;
}
export interface AgentMailBindingRepo {
  findByWorkspace(workspaceId: string): Promise<AgentMailBinding | null>;
  /** Atomic compare-and-set for one shared workspace mailbox; false leaves the old binding intact. */
  claim(binding: AgentMailBinding, expectedMailboxId: string | null): Promise<boolean>;
}
