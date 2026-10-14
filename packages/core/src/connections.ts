import { randomUUID } from "node:crypto";
import type {
  ConnectionProvider,
  ConnectionStatus,
  Destination,
  Connection as WireConnection,
} from "@hush/contracts";
import {
  CONNECTION_LABEL_MAX_LENGTH,
  CONNECTION_SCOPE_MAX_LENGTH,
  CONNECTION_SCOPES_MAX,
  CONNECTION_STATE_MAX_LENGTH,
  connectionFlows,
  connectionKind,
  connectionProviderLabel,
  DESTINATION_FIELDS_MAX,
  DestinationSchema,
  destinationId,
  parseDestinationId,
} from "@hush/contracts";
import type { ChatDeps } from "./chat.js";
import { BotNotFoundError, requireBot } from "./chat.js";
import type { Connection } from "./domain.js";
import {
  ConnectionNotFoundError,
  ConnectionStateError,
  DeliveryError,
  deliveryFailureOf,
  deliveryReasonOf,
  ProviderUnavailableError,
  VaultError,
} from "./errors.js";
import type { OAuthGrant } from "./integrations/oauth-client.js";
import type { ProviderRegistry } from "./integrations/registry.js";
import { canConnectInBrowser, canConnectWithToken, labelReader } from "./integrations/registry.js";
import type { ConnectionTokenBlob } from "./integrations/token-blob.js";
import {
  decodeConnectionToken,
  encodeConnectionToken,
  readConnectionToken,
} from "./integrations/token-blob.js";
import { connectionLockKey } from "./jobs.js";
import type { StateKey } from "./oauth-state.js";
import {
  CONNECTION_STATE_TTL_MS,
  codeChallenge,
  connectionStateHash,
  connectionStateTarget,
  createCodeVerifier,
  newConnectionStateNonce,
  signConnectionState,
  verifyConnectionState,
} from "./oauth-state.js";
import { ConnectionConflictError } from "./repos.js";
import type { SecretRef, SecretVault } from "./secret-vault.js";

/**
 * The connections hub: an owner's verified sign-ins to their own accounts
 * and properties, one row per bot and provider, tokens only ever in the
 * vault. Core moves rows through pending → connected → expired | revoked,
 * hands adapters a SecretRef, and never logs, echoes or stores a token, a
 * label or a provider's words: every error here is fixed text.
 */
export interface ConnectionDeps extends Pick<ChatDeps, "repos" | "now" | "locks"> {
  vault: SecretVault;
  providers: ProviderRegistry;
  /** Signs the state `begin` issues; at least 16 bytes the composition root keeps for the process. */
  stateKey: StateKey;
}

/** What the token path needs: everything but the state key the browser flow signs with. */
export type ConnectionTokenDeps = Pick<
  ConnectionDeps,
  "repos" | "now" | "locks" | "vault" | "providers"
>;

/** A pending row counts only this long: the authorize URL is dead after it. */
export const CONNECTION_PENDING_TTL_MS = CONNECTION_STATE_TTL_MS;
/** An access token due within this is refreshed before use. */
export const TOKEN_REFRESH_SKEW_MS = 60_000;
/** The target id of a social connection's one destination: the account itself. */
export const SOCIAL_DESTINATION_TARGET = "account";
/** Keeps the row's JSON column bounded whatever a provider lists. */
export const CONNECTION_DESTINATIONS_MAX = 100;
const DESTINATION_NAME_MAX_LENGTH = 120;
const DESTINATION_FIELD_ID_MAX_LENGTH = 64;
const DESTINATION_FIELD_TYPE_MAX_LENGTH = 32;

/** A connected row whose grant end passed reads as expired without a write. */
export function connectionStatusAt(
  connection: Pick<Connection, "status" | "expiresAt">,
  now: Date,
): ConnectionStatus {
  if (
    connection.status === "connected" &&
    connection.expiresAt &&
    connection.expiresAt.getTime() <= now.getTime()
  ) {
    return "expired";
  }
  return connection.status;
}

export function isConnectionConnected(
  connection: Pick<Connection, "status" | "expiresAt">,
  now: Date,
): boolean {
  return connectionStatusAt(connection, now) === "connected";
}

/** A pending row is live only while its state is unconsumed and younger than the window. */
export function isConnectionPendingLive(
  connection: Pick<Connection, "status" | "stateHash" | "createdAt">,
  now: Date,
): boolean {
  return (
    connection.status === "pending" &&
    connection.stateHash !== undefined &&
    connection.createdAt.getTime() + CONNECTION_PENDING_TTL_MS > now.getTime()
  );
}

/** Wire connection — never carries userId, a secret id, a state hash or a label. */
export function wireConnection(connection: Connection, now: Date): WireConnection {
  return {
    id: connection.id,
    botId: connection.botId,
    provider: connection.provider,
    kind: connection.kind,
    status: connectionStatusAt(connection, now),
    scopes: [...connection.scopes],
    ...(connection.expiresAt ? { expiresAt: connection.expiresAt.toISOString() } : {}),
    createdAt: connection.createdAt.toISOString(),
    lastVerifiedAt: connection.lastVerifiedAt?.toISOString() ?? null,
    revokedAt: connection.revokedAt?.toISOString() ?? null,
  };
}

/** The pasted-key shape a self-hosted WordPress adapter expects. */
export function wordPressApplicationSecret(input: { login: string; password: string }): string {
  return `${input.login}:${input.password}`;
}

type ClearableKey = "secretId" | "pkceVerifierSecretId" | "stateHash" | "expiresAt";

/** A copy with the optional keys dropped, so a repository clears the column instead of keeping it. */
function without(connection: Connection, keys: readonly ClearableKey[]): Connection {
  const copy: Connection = { ...connection };
  for (const key of keys) delete copy[key];
  return copy;
}

function clampScopes(scopes: readonly string[]): string[] {
  return scopes
    .filter((scope) => scope.length > 0 && scope.length <= CONNECTION_SCOPE_MAX_LENGTH)
    .slice(0, CONNECTION_SCOPES_MAX);
}

function clip(value: string, max: number): string {
  return value.length <= max ? value : value.slice(0, max).trimEnd();
}

/** Core's own errors keep their meaning across a provider call. */
function isCoreError(error: unknown): boolean {
  return (
    error instanceof ProviderUnavailableError ||
    error instanceof ConnectionStateError ||
    error instanceof ConnectionNotFoundError ||
    error instanceof ConnectionConflictError ||
    error instanceof BotNotFoundError ||
    error instanceof VaultError
  );
}

/**
 * Whatever a provider call threw, as core's DeliveryError with a fixed
 * reason: an adapter's raw error could carry the provider's body, a URL or
 * a token in its message, and nothing of it may cross. Core's own errors
 * pass through.
 */
function asDelivery(error: unknown): unknown {
  if (error instanceof DeliveryError || isCoreError(error)) return error;
  return new DeliveryError(deliveryFailureOf(error));
}

/**
 * Seals a token blob under the row's id, after proving it reads back the
 * way adapters will read it: a grant the blob cannot hold (an empty or
 * oversized token) is the provider's failure now, not a dead connection later.
 */
async function sealToken(
  deps: Pick<ConnectionDeps, "vault">,
  row: Pick<Connection, "id">,
  blob: ConnectionTokenBlob,
): Promise<SecretRef> {
  const plaintext = encodeConnectionToken(blob);
  try {
    decodeConnectionToken(plaintext);
  } catch {
    throw new DeliveryError("provider");
  }
  return deps.vault.put(plaintext, row.id);
}

/**
 * What the connection can publish to or measure, listed from every adapter
 * configured for its provider: the account itself for a social network, the
 * collections of a CMS, the repositories of an installation, the properties
 * of an analytics account. Names are the owner's property names, never a
 * person. A malformed listing is the provider's failure.
 */
async function providerDestinations(
  registry: ProviderRegistry,
  connection: Pick<Connection, "id" | "provider">,
  secret: SecretRef,
): Promise<Destination[]> {
  const { provider } = connection;
  const raw: Omit<Destination, "id" | "connectionId" | "provider">[] = [];
  const targets: string[] = [];
  const add = (target: string, destination: (typeof raw)[number]) => {
    targets.push(target);
    raw.push(destination);
  };
  if (registry.social[provider]) {
    add(SOCIAL_DESTINATION_TARGET, { kind: "social", name: connectionProviderLabel(provider) });
  }
  const cms = registry.cms[provider];
  if (cms) {
    for (const destination of await cms.destinations(secret)) {
      add(destination.id, {
        kind: "cms",
        name: clip(destination.name, DESTINATION_NAME_MAX_LENGTH),
        fields: destination.fields.slice(0, DESTINATION_FIELDS_MAX).map((field) => ({
          id: clip(field.id, DESTINATION_FIELD_ID_MAX_LENGTH),
          type: clip(field.type, DESTINATION_FIELD_TYPE_MAX_LENGTH),
        })),
      });
    }
  }
  const repo = registry.repo[provider];
  if (repo) {
    for (const repository of await repo.listRepos(secret)) {
      add(repository.id, {
        kind: "repo",
        name: clip(repository.fullName, DESTINATION_NAME_MAX_LENGTH),
      });
    }
  }
  const analytics = registry.analytics[provider];
  if (analytics) {
    for (const site of await analytics.sites(secret)) {
      add(site.id, { kind: "analytics", name: clip(site.name, DESTINATION_NAME_MAX_LENGTH) });
    }
  }
  const destinations: Destination[] = [];
  for (const [index, destination] of raw.slice(0, CONNECTION_DESTINATIONS_MAX).entries()) {
    const target = targets[index] ?? "";
    let parsed: ReturnType<typeof DestinationSchema.safeParse>;
    try {
      parsed = DestinationSchema.safeParse({
        id: destinationId(connection.id, target),
        connectionId: connection.id,
        provider,
        ...destination,
      });
    } catch {
      throw new DeliveryError("provider");
    }
    if (!parsed.success) throw new DeliveryError("provider");
    destinations.push(parsed.data);
  }
  return destinations;
}

/** Trimmed and clipped; empty means the provider has no name for the account. */
async function readLabel(
  registry: ProviderRegistry,
  provider: ConnectionProvider,
  secret: SecretRef,
): Promise<string | null> {
  const read = labelReader(registry, provider);
  if (!read) throw new ProviderUnavailableError();
  const label = ((await read(secret)) ?? "").trim();
  return label ? clip(label, CONNECTION_LABEL_MAX_LENGTH) : null;
}

/**
 * Writes `patch` over the row's latest version: one re-read on conflict,
 * so a concurrent refresh or revoke is never undone blindly. The patch may
 * return null to leave the row as it stands. Null when the row is gone.
 */
async function patchConnection(
  deps: Pick<ConnectionDeps, "repos">,
  row: Connection,
  patch: (current: Connection) => Connection | null,
): Promise<Connection | null> {
  let current: Connection | null = row;
  for (let attempt = 0; attempt < 2 && current; attempt += 1) {
    const next = patch(current);
    if (!next) return current;
    try {
      return await deps.repos.connections.update(next);
    } catch (error) {
      if (!(error instanceof ConnectionConflictError)) throw error;
      current = await deps.repos.connections.findById(row.botId, row.id);
    }
  }
  if (current) throw new ConnectionConflictError();
  return null;
}

/** The bot's grants at any of the connection's destinations end with it. */
async function revokeGrantsAt(
  deps: Pick<ConnectionDeps, "repos" | "now">,
  connection: Pick<Connection, "id" | "botId">,
): Promise<void> {
  const now = deps.now();
  for (const grant of await deps.repos.standingGrants.listByBot(connection.botId)) {
    if (grant.revokedAt !== null) continue;
    if (parseDestinationId(grant.destinationId)?.connectionId !== connection.id) continue;
    // A targeted write: a blind update from this read could undo a pause or move a stops revoke.
    // Queued items under a mandate go back to the owner at send time (the grant is no longer live).
    await deps.repos.standingGrants.revoke(connection.botId, grant.id, now);
  }
}

/** Serializes everything that reads or replaces a connection's token, across verify and delivery. */
export function withConnectionLock<T>(
  deps: Pick<ConnectionDeps, "locks">,
  connectionId: string,
  work: () => Promise<T>,
): Promise<T> {
  return deps.locks.withLock(connectionLockKey(connectionId), work);
}

/** The owner's connection, or ConnectionNotFoundError (someone else's is indistinguishable from a missing one). */
async function requireConnection(
  deps: Pick<ConnectionDeps, "repos">,
  input: { userId: string; botId: string; id: string },
): Promise<Connection> {
  await requireBot(deps, input.userId, input.botId);
  const connection = await deps.repos.connections.findById(input.botId, input.id);
  if (!connection) throw new ConnectionNotFoundError();
  return connection;
}

/**
 * The bot's connections as the Connections view lists them: revoked ones
 * included, pending ones only while their authorize URL is live, and the
 * destinations of the connected ones. Throws BotNotFoundError.
 */
export async function listConnections(
  deps: Pick<ConnectionDeps, "repos" | "now">,
  input: { userId: string; botId: string },
): Promise<{ connections: Connection[]; destinations: Destination[] }> {
  await requireBot(deps, input.userId, input.botId);
  const now = deps.now();
  const connections = (await deps.repos.connections.listByBot(input.botId)).filter(
    (connection) => connection.status !== "pending" || isConnectionPendingLive(connection, now),
  );
  return {
    connections,
    destinations: connections
      .filter((connection) => isConnectionConnected(connection, now))
      .flatMap((connection) => connection.destinations),
  };
}

/**
 * The connection and destination an item or grant names, when the bot's
 * connection is connected right now; null otherwise, so the caller degrades
 * the item to handoff instead of failing silently.
 */
export async function findConnectedDestination(
  deps: Pick<ConnectionDeps, "repos" | "now">,
  input: { botId: string; destinationId: string },
): Promise<{ connection: Connection; destination: Destination } | null> {
  const parsed = parseDestinationId(input.destinationId);
  if (!parsed) return null;
  const connection = await deps.repos.connections.findById(input.botId, parsed.connectionId);
  if (!connection || !isConnectionConnected(connection, deps.now())) return null;
  const destination = connection.destinations.find((each) => each.id === input.destinationId);
  return destination ? { connection, destination } : null;
}

/**
 * Starts a browser flow: a pending row holding the PKCE verifier (in the
 * vault) and the hash of a signed, single-use state, and the URL to open.
 * Throws BotNotFoundError or ProviderUnavailableError.
 */
export async function beginConnection(
  deps: ConnectionDeps,
  input: { userId: string; botId: string; provider: ConnectionProvider; target?: string },
): Promise<{ authorizeUrl: string; state: string; connection: Connection }> {
  await requireBot(deps, input.userId, input.botId);
  const client = deps.providers.oauth[input.provider];
  if (!client || !canConnectInBrowser(deps.providers, input.provider)) {
    throw new ProviderUnavailableError();
  }
  const now = deps.now();
  const id = randomUUID();
  const state = signConnectionState(
    deps.stateKey,
    {
      userId: input.userId,
      botId: input.botId,
      provider: input.provider,
      target: boundTarget(input.provider, input.target),
    },
    { nonce: newConnectionStateNonce(), issuedAt: now.getTime() },
  );
  const verifier = createCodeVerifier();
  let authorizeUrl: string;
  try {
    authorizeUrl = client.authorizeUrl(state, codeChallenge(verifier), input.target);
  } catch (error) {
    throw asDelivery(error);
  }
  await retirePending(deps, input.botId, input.provider);
  const pkce = await deps.vault.put(verifier, id);
  const connection: Connection = {
    id,
    botId: input.botId,
    userId: input.userId,
    provider: input.provider,
    kind: connectionKind(input.provider),
    status: "pending",
    scopes: [],
    destinations: [],
    pkceVerifierSecretId: pkce.id,
    stateHash: connectionStateHash(state),
    lastVerifiedAt: null,
    revokedAt: null,
    version: 1,
    createdAt: now,
    updatedAt: now,
  };
  try {
    await deps.repos.connections.create(connection);
  } catch (error) {
    await deps.vault.delete(pkce);
    throw error;
  }
  return { authorizeUrl, state, connection };
}

/**
 * The pending row a callback's state names, after the state proved fresh and
 * bound to that row's owner, bot and provider. The row then drops its hash,
 * so a replayed state finds nothing. Throws ConnectionStateError.
 */
/**
 * A flow that hands a token back (WordPress over hush://) binds the site's
 * origin into its state, so a hand-back from any other site is refused; a
 * code callback binds nothing, whatever `begin` was told.
 */
function boundTarget(provider: ConnectionProvider, target: string | undefined): string {
  return connectionFlows(provider).includes("token") ? connectionStateTarget(target) : "";
}

async function consumeState(
  deps: Pick<ConnectionDeps, "repos" | "now" | "stateKey">,
  provider: ConnectionProvider,
  state: string,
  target = "",
): Promise<Connection> {
  if (!state || state.length > CONNECTION_STATE_MAX_LENGTH) throw new ConnectionStateError();
  const now = deps.now();
  const row = await deps.repos.connections.findByStateHash(connectionStateHash(state));
  if (
    row?.status !== "pending" ||
    row.provider !== provider ||
    !verifyConnectionState(deps.stateKey, state, { ...row, target }, now)
  ) {
    throw new ConnectionStateError();
  }
  try {
    return await deps.repos.connections.update({ ...without(row, ["stateHash"]), updatedAt: now });
  } catch (error) {
    if (error instanceof ConnectionConflictError) throw new ConnectionStateError();
    throw error;
  }
}

/** A pending row that will never complete keeps nothing in the vault. */
async function discardPending(deps: Pick<ConnectionDeps, "vault">, row: Connection): Promise<void> {
  if (row.pkceVerifierSecretId) await deps.vault.delete({ id: row.pkceVerifierSecretId });
}

/**
 * A new begin retires the bot's earlier pending flows for the provider: their
 * verifier leaves the vault and their state is spent, so one authorize URL
 * is live per bot and provider and an abandoned one keeps nothing. A row
 * that completes or is revoked meanwhile is left as it is.
 */
async function retirePending(
  deps: Pick<ConnectionDeps, "repos" | "now" | "vault">,
  botId: string,
  provider: ConnectionProvider,
): Promise<void> {
  const now = deps.now();
  const open = (row: Connection) =>
    row.status === "pending" &&
    (row.stateHash !== undefined || row.pkceVerifierSecretId !== undefined);
  for (const row of await deps.repos.connections.listByBot(botId)) {
    if (row.provider !== provider || !open(row)) continue;
    await discardPending(deps, row);
    try {
      await patchConnection(deps, row, (current) =>
        open(current)
          ? { ...without(current, ["stateHash", "pkceVerifierSecretId"]), updatedAt: now }
          : null,
      );
    } catch (error) {
      if (!(error instanceof ConnectionConflictError)) throw error;
    }
  }
}

/**
 * Seals the credential, proves it with one read call when the flow did not
 * (`verify`), lists destinations and stores the row connected. Any failure
 * deletes the sealed credential again. `stored` says whether the row exists
 * (a pending browser flow) or is new (a pasted key).
 */
async function activate(
  deps: Pick<ConnectionDeps, "repos" | "now" | "vault" | "providers">,
  row: Connection,
  blob: ConnectionTokenBlob,
  grant: { scopes: readonly string[]; expiresAt?: Date },
  options: { verify: boolean; stored: boolean },
): Promise<{ connection: Connection; destinations: Destination[] }> {
  let secret: SecretRef | null = null;
  let destinations: Destination[];
  try {
    secret = await sealToken(deps, row, blob);
    if (options.verify) await readLabel(deps.providers, row.provider, secret);
    destinations = await providerDestinations(deps.providers, row, secret);
  } catch (error) {
    if (secret) await deps.vault.delete(secret);
    if (options.stored) await discardPending(deps, row);
    throw asDelivery(error);
  }
  await discardPending(deps, row);
  const now = deps.now();
  const connected: Connection = {
    ...without(row, ["pkceVerifierSecretId", "stateHash", "expiresAt"]),
    status: "connected",
    scopes: clampScopes(grant.scopes),
    secretId: secret.id,
    destinations,
    ...(grant.expiresAt ? { expiresAt: grant.expiresAt } : {}),
    lastVerifiedAt: now,
    revokedAt: null,
    updatedAt: now,
  };
  if (!options.stored) {
    try {
      await deps.repos.connections.create(connected);
    } catch (error) {
      await deps.vault.delete(secret);
      throw error;
    }
    return { connection: connected, destinations };
  }
  try {
    return { connection: await deps.repos.connections.update(connected), destinations };
  } catch (error) {
    await deps.vault.delete(secret);
    if (error instanceof ConnectionConflictError) throw new ConnectionStateError();
    throw error;
  }
}

/** The row keeps a grant end only when nothing can refresh past it. */
function grantEnd(grant: OAuthGrant): Date | undefined {
  return grant.expiresAt && !grant.refreshToken ? grant.expiresAt : undefined;
}

function blobOf(grant: OAuthGrant, target?: string): ConnectionTokenBlob {
  return {
    accessToken: grant.accessToken,
    ...(grant.refreshToken ? { refreshToken: grant.refreshToken } : {}),
    ...(grant.expiresAt ? { expiresAt: grant.expiresAt.toISOString() } : {}),
    ...(target ? { target } : {}),
  };
}

/**
 * The OAuth callback: redeems the single-use code with the PKCE verifier
 * the pending row kept, seals the tokens, lists destinations and marks the
 * row connected. No session: the state alone names the owner and bot.
 * Throws ConnectionStateError, ProviderUnavailableError or DeliveryError.
 */
export async function completeConnection(
  deps: ConnectionDeps,
  input: { provider: ConnectionProvider; state: string; code: string; installationId?: string },
): Promise<{ connection: Connection; destinations: Destination[] }> {
  const client = deps.providers.oauth[input.provider];
  if (!client) throw new ProviderUnavailableError();
  const pending = await consumeState(deps, input.provider, input.state);
  let verifier = "";
  if (pending.pkceVerifierSecretId) {
    try {
      verifier = await deps.vault.get({ id: pending.pkceVerifierSecretId });
    } catch {
      throw new ConnectionStateError();
    }
  }
  let grant: OAuthGrant;
  try {
    grant = await client.exchange(
      input.code,
      verifier,
      input.installationId ? { installationId: input.installationId } : undefined,
    );
  } catch (error) {
    await discardPending(deps, pending);
    throw asDelivery(error);
  }
  return activate(
    deps,
    pending,
    blobOf(grant),
    { scopes: grant.scopes, expiresAt: grantEnd(grant) },
    { verify: false, stored: true },
  );
}

/**
 * A browser flow that hands a key back instead of a code (WordPress
 * application passwords over hush:// or the web's paste form): the state
 * names the pending row, the key is verified with one read call and sealed.
 * Throws ConnectionStateError, ProviderUnavailableError or DeliveryError.
 */
export async function completeTokenConnection(
  deps: ConnectionDeps,
  input: { provider: ConnectionProvider; state: string; secret: string; target?: string },
): Promise<{ connection: Connection; destinations: Destination[] }> {
  if (!canConnectWithToken(deps.providers, input.provider)) throw new ProviderUnavailableError();
  const pending = await consumeState(
    deps,
    input.provider,
    input.state,
    boundTarget(input.provider, input.target),
  );
  return activate(
    deps,
    pending,
    { accessToken: input.secret, ...(input.target ? { target: input.target } : {}) },
    { scopes: [] },
    { verify: true, stored: true },
  );
}

/**
 * A pasted key: verified with one read call, sealed, and stored connected
 * with its destinations. The key is never echoed or logged. Throws
 * BotNotFoundError, ProviderUnavailableError or DeliveryError.
 */
export async function connectWithToken(
  deps: ConnectionTokenDeps,
  input: {
    userId: string;
    botId: string;
    provider: ConnectionProvider;
    secret: string;
    target?: string;
  },
): Promise<{ connection: Connection; destinations: Destination[] }> {
  await requireBot(deps, input.userId, input.botId);
  if (!canConnectWithToken(deps.providers, input.provider)) throw new ProviderUnavailableError();
  const now = deps.now();
  const row: Connection = {
    id: randomUUID(),
    botId: input.botId,
    userId: input.userId,
    provider: input.provider,
    kind: connectionKind(input.provider),
    status: "pending",
    scopes: [],
    destinations: [],
    lastVerifiedAt: null,
    revokedAt: null,
    version: 1,
    createdAt: now,
    updatedAt: now,
  };
  return activate(
    deps,
    row,
    { accessToken: input.secret, ...(input.target ? { target: input.target } : {}) },
    { scopes: [] },
    { verify: true, stored: false },
  );
}

/** Marks the row expired (one re-read on conflict) and returns the auth failure to throw. */
async function expire(
  deps: Pick<ConnectionDeps, "repos" | "now">,
  row: Connection,
): Promise<DeliveryError> {
  const now = deps.now();
  await patchConnection(deps, row, (current) =>
    current.status === "connected" ? { ...current, status: "expired", updatedAt: now } : null,
  );
  return new DeliveryError("auth");
}

/**
 * The row with a token that is good for at least TOKEN_REFRESH_SKEW_MS:
 * refreshed through the provider's client when due, the new blob sealed
 * and swapped in by compare-and-set, the old one deleted. A token that
 * cannot be refreshed, or a refresh the provider refuses, expires the row.
 */
async function refreshIfDue(
  deps: ConnectionTokenDeps,
  row: Connection,
  now: Date,
): Promise<Connection> {
  if (!row.secretId) throw new DeliveryError("auth");
  let blob: ConnectionTokenBlob;
  try {
    blob = await readConnectionToken(deps.vault, { id: row.secretId });
  } catch {
    throw await expire(deps, row);
  }
  const client = deps.providers.oauth[row.provider];
  try {
    client?.validateStoredGrant?.(blob);
  } catch {
    throw await expire(deps, row);
  }
  const dueAt = blob.expiresAt ? Date.parse(blob.expiresAt) : Number.NaN;
  if (Number.isNaN(dueAt) || dueAt - TOKEN_REFRESH_SKEW_MS > now.getTime()) return row;
  if (!blob.refreshToken || !client) throw await expire(deps, row);
  let grant: OAuthGrant;
  try {
    grant = await client.refresh(blob.refreshToken);
  } catch (error) {
    if (deliveryReasonOf(error) === "auth") throw await expire(deps, row);
    throw asDelivery(error);
  }
  const next: ConnectionTokenBlob = {
    accessToken: grant.accessToken,
    refreshToken: grant.refreshToken ?? blob.refreshToken,
    ...(grant.expiresAt ? { expiresAt: grant.expiresAt.toISOString() } : {}),
    ...(blob.target ? { target: blob.target } : {}),
  };
  const secret = await sealToken(deps, row, next);
  let stored: Connection;
  try {
    stored = await deps.repos.connections.update({
      ...row,
      secretId: secret.id,
      scopes: grant.scopes.length > 0 ? clampScopes(grant.scopes) : row.scopes,
      updatedAt: now,
    });
  } catch (error) {
    await deps.vault.delete(secret);
    throw error;
  }
  await deps.vault.delete({ id: row.secretId });
  return stored;
}

/**
 * Runs `work` with the connection's current token ref, under the connection
 * lock, after refreshing a token that is due: a verify and a delivery never
 * race over one credential, and a refreshed blob replaces the ref atomically.
 * An "auth" failure from `work` (the provider refused the token) marks the
 * row expired. `work` must not re-enter the same connection's lock. Throws
 * DeliveryError("auth") for a pending, revoked or dead connection.
 */
export async function withFreshToken<T>(
  deps: ConnectionTokenDeps,
  connection: Pick<Connection, "id" | "botId">,
  work: (connection: Connection, secret: SecretRef) => Promise<T>,
): Promise<T> {
  return withConnectionLock(deps, connection.id, async () => {
    const now = deps.now();
    const row = await deps.repos.connections.findById(connection.botId, connection.id);
    if (!row?.secretId || (row.status !== "connected" && row.status !== "expired")) {
      throw new DeliveryError("auth");
    }
    if (row.expiresAt && row.expiresAt.getTime() <= now.getTime()) throw await expire(deps, row);
    const current = await refreshIfDue(deps, row, now);
    if (!current.secretId) throw new DeliveryError("auth");
    try {
      return await work(current, { id: current.secretId });
    } catch (error) {
      if (deliveryReasonOf(error) === "auth") throw await expire(deps, current);
      throw asDelivery(error);
    }
  });
}

/**
 * The explicit Check: one live read call. Returns the provider's label for
 * the account, never stored, and the row with `lastVerifiedAt` moved, or
 * the row marked expired with a null label when the provider refused the
 * token. Pending and revoked rows are returned as they are. Throws
 * BotNotFoundError, ConnectionNotFoundError, ProviderUnavailableError or
 * DeliveryError for anything but an auth failure.
 */
export async function checkConnection(
  deps: ConnectionTokenDeps,
  input: { userId: string; botId: string; id: string },
): Promise<{ connection: Connection; label: string | null }> {
  const row = await requireConnection(deps, input);
  if (row.status === "pending" || row.status === "revoked") return { connection: row, label: null };
  try {
    return await withFreshToken(deps, row, async (current, secret) => {
      const label = await readLabel(deps.providers, current.provider, secret);
      const now = deps.now();
      const verified = await patchConnection(deps, current, (latest) => ({
        ...latest,
        status: "connected",
        lastVerifiedAt: now,
        updatedAt: now,
      }));
      return { connection: verified ?? current, label };
    });
  } catch (error) {
    if (deliveryReasonOf(error) !== "auth") throw error;
    const expired = await deps.repos.connections.findById(input.botId, input.id);
    return { connection: expired ?? row, label: null };
  }
}

/**
 * Re-lists the connection's destinations from the provider and stores them.
 * Throws BotNotFoundError, ConnectionNotFoundError or DeliveryError
 * ("auth" when the connection is not connected).
 */
export async function listConnectionDestinations(
  deps: ConnectionTokenDeps,
  input: { userId: string; botId: string; id: string },
): Promise<{ connection: Connection; destinations: Destination[] }> {
  const row = await requireConnection(deps, input);
  if (!isConnectionConnected(row, deps.now())) throw new DeliveryError("auth");
  return withFreshToken(deps, row, async (current, secret) => {
    const destinations = await providerDestinations(deps.providers, current, secret);
    const now = deps.now();
    const stored = await patchConnection(deps, current, (latest) => ({
      ...latest,
      destinations,
      updatedAt: now,
    }));
    return { connection: stored ?? current, destinations };
  });
}

/**
 * Best-effort revocation at the provider, then the sealed credential is
 * deleted, the bot's grants at its destinations end, and the row reads
 * revoked. Idempotent. Runs under the connection lock.
 */
async function revokeRow(deps: ConnectionTokenDeps, row: Connection): Promise<Connection> {
  const current = (await deps.repos.connections.findById(row.botId, row.id)) ?? row;
  if (current.status === "revoked") return current;
  const now = deps.now();
  if (current.secretId) {
    const client = deps.providers.oauth[current.provider];
    if (client?.revoke) {
      try {
        const blob = await readConnectionToken(deps.vault, { id: current.secretId });
        await client.revoke(blob.accessToken);
      } catch {
        // Best effort: the credential is deleted here whatever the provider said.
      }
    }
    await deps.vault.delete({ id: current.secretId });
  }
  await discardPending(deps, current);
  await revokeGrantsAt(deps, current);
  const revoked = (latest: Connection): Connection | null =>
    latest.status === "revoked"
      ? null
      : {
          ...without(latest, ["secretId", "pkceVerifierSecretId", "stateHash"]),
          status: "revoked",
          revokedAt: now,
          updatedAt: now,
        };
  return (await patchConnection(deps, current, revoked)) ?? (revoked(current) as Connection);
}

/** The owner's Revoke. Throws BotNotFoundError or ConnectionNotFoundError. */
export async function revokeConnection(
  deps: ConnectionTokenDeps,
  input: { userId: string; botId: string; id: string },
): Promise<Connection> {
  const row = await requireConnection(deps, input);
  return withConnectionLock(deps, row.id, () => revokeRow(deps, row));
}

async function revokeRows(deps: ConnectionTokenDeps, rows: readonly Connection[]): Promise<number> {
  let revoked = 0;
  for (const row of rows) {
    if (row.status === "revoked") continue;
    await withConnectionLock(deps, row.id, () => revokeRow(deps, row));
    revoked += 1;
  }
  return revoked;
}

/** On bot deletion: every connection of the bot, and so every grant. Returns how many were live. */
export async function revokeAllForBot(deps: ConnectionTokenDeps, botId: string): Promise<number> {
  return revokeRows(deps, await deps.repos.connections.listByBot(botId));
}

/** On account deletion: every connection across the owner's bots. Returns how many were live. */
export async function revokeAllForUser(deps: ConnectionTokenDeps, userId: string): Promise<number> {
  return revokeRows(deps, await deps.repos.connections.listByUser(userId));
}
