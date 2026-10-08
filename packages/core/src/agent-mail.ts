import type { AgentMailbox, AgentMailThreadMessages, AgentMailThreads } from "@hush/contracts";
import { AgentMailboxSchema } from "@hush/contracts";
import type { Repos } from "./repos.js";

/** Only opaque Hush identifiers cross this provider-neutral boundary as scope. */
export interface AgentMailScope {
  workspaceId: string;
  mailboxId?: string;
}
export interface AgentMailProvider {
  get(scope: AgentMailScope): Promise<AgentMailbox | null>;
  list(scope: AgentMailScope): Promise<AgentMailbox[]>;
  create(scope: AgentMailScope): Promise<AgentMailbox>;
  threads(scope: AgentMailScope, cursor?: string): Promise<AgentMailThreads>;
  thread(
    scope: AgentMailScope,
    threadId: string,
    cursor?: string,
  ): Promise<AgentMailThreadMessages>;
}
export class AgentMailUnavailableError extends Error {
  constructor() {
    super("Mail is not configured");
    this.name = "AgentMailUnavailableError";
  }
}
export class AgentMailNotFoundError extends Error {
  constructor() {
    super("Mailbox not found");
    this.name = "AgentMailNotFoundError";
  }
}
export class AgentMailConflictError extends Error {
  constructor() {
    super("Workspace mailbox changed");
    this.name = "AgentMailConflictError";
  }
}
export class AgentMailProviderError extends Error {
  constructor() {
    super("Mail service unavailable");
    this.name = "AgentMailProviderError";
  }
}
export interface AgentMailDeps {
  repos: Repos;
  mailProvider: AgentMailProvider | null;
}

async function scopeFor(deps: AgentMailDeps, userId: string): Promise<AgentMailScope> {
  const binding = await deps.repos.agentMailBindings.findByWorkspace(userId);
  return {
    workspaceId: userId,
    ...(binding ? { mailboxId: binding.mailboxId } : {}),
  };
}
function provider(deps: AgentMailDeps): AgentMailProvider {
  if (!deps.mailProvider) throw new AgentMailUnavailableError();
  return deps.mailProvider;
}
export async function getAgentMailbox(deps: AgentMailDeps, userId: string) {
  const scope = await scopeFor(deps, userId);
  const mailbox = deps.mailProvider && scope.mailboxId ? await deps.mailProvider.get(scope) : null;
  if (mailbox && mailbox.id !== scope.mailboxId) throw new AgentMailProviderError();
  return { available: deps.mailProvider !== null, mailbox };
}
export async function listAgentMailboxes(deps: AgentMailDeps, userId: string) {
  const scope = await scopeFor(deps, userId);
  const inboxes = await provider(deps).list(scope);
  return {
    inboxes: inboxes.map(({ id, address }) => ({ id, address, active: id === scope.mailboxId })),
  };
}
async function bind(
  deps: AgentMailDeps,
  scope: AgentMailScope,
  mailbox: AgentMailbox,
): Promise<AgentMailbox> {
  const parsed = AgentMailboxSchema.safeParse(mailbox);
  if (!parsed.success) throw new AgentMailProviderError();
  const binding = { workspaceId: scope.workspaceId, mailboxId: parsed.data.id };
  if (!(await deps.repos.agentMailBindings.claim(binding, scope.mailboxId ?? null))) {
    const current = await deps.repos.agentMailBindings.findByWorkspace(scope.workspaceId);
    // Concurrent idempotent creates can both recover the same provider resource.
    if (current?.mailboxId !== mailbox.id) throw new AgentMailConflictError();
  }
  return parsed.data;
}
export async function createAgentMailbox(deps: AgentMailDeps, userId: string) {
  const scope = await scopeFor(deps, userId);
  const mail = provider(deps);
  if (scope.mailboxId) {
    const current = await mail.get(scope);
    if (current && current.id !== scope.mailboxId) throw new AgentMailProviderError();
    if (current) return { mailbox: current };
  }
  return { mailbox: await bind(deps, scope, await mail.create(scope)) };
}
export async function assignAgentMailbox(deps: AgentMailDeps, userId: string, inboxId: string) {
  const scope = await scopeFor(deps, userId);
  // Resolve only from the workspace's pod; arbitrary provider IDs never enter this service.
  const inboxes = await provider(deps).list(scope);
  const mailbox = inboxes.find((candidate) => candidate.id === inboxId);
  if (!mailbox) throw new AgentMailNotFoundError();
  return { mailbox: await bind(deps, scope, mailbox) };
}
export async function listAgentMailThreads(deps: AgentMailDeps, userId: string, cursor?: string) {
  const scope = await scopeFor(deps, userId);
  const mail = provider(deps);
  if (!scope.mailboxId) throw new AgentMailNotFoundError();
  return mail.threads(scope, cursor);
}
export async function getAgentMailThread(
  deps: AgentMailDeps,
  userId: string,
  threadId: string,
  cursor?: string,
) {
  const scope = await scopeFor(deps, userId);
  const mail = provider(deps);
  if (!scope.mailboxId) throw new AgentMailNotFoundError();
  return mail.thread(scope, threadId, cursor);
}
