import type { ChannelVisibility } from "@hush/contracts";

export interface ChannelRecord {
  id: string;
  teamId: string;
  name: string;
  visibility: ChannelVisibility;
  createdByMemberId: string;
  /** Exact team-scoped memberships; leaving and rejoining cannot restore a private grant. */
  memberIds: string[];
  botIds: string[];
  createdAt: Date;
}

export interface ChannelMessageRecord {
  id: string;
  channelId: string;
  seq: number;
  authorMemberId: string;
  clientNonce: string;
  text: string;
  createdAt: Date;
}

export class ChannelNameConflictError extends Error {
  constructor() {
    super("Channel name unavailable");
    this.name = "ChannelNameConflictError";
  }
}

export class ChannelMessageConflictError extends Error {
  constructor() {
    super("Channel message retry changed");
    this.name = "ChannelMessageConflictError";
  }
}

/** Every operation checks current team membership; private channels have no owner bypass. */
export interface ChannelRepo {
  list(teamId: string, userId: string): Promise<ChannelRecord[]>;
  find(channelId: string, userId: string): Promise<ChannelRecord | null>;
  /** Atomic membership guard plus insert; null means the actor no longer belongs to the team. */
  create(channel: ChannelRecord, userId: string): Promise<ChannelRecord | null>;
  /** Insert-if-absent by public team/name; never resets an existing channel or its membership. */
  ensureDefault(channel: ChannelRecord, userId: string): Promise<ChannelRecord | null>;
  messages(
    channelId: string,
    userId: string,
    after: number,
    limit: number,
  ): Promise<ChannelMessageRecord[] | null>;
  /**
   * Guard current access, derive the author's membership, deduplicate the nonce and allocate
   * the next sequence atomically. A retry with different text throws ChannelMessageConflictError.
   */
  append(input: {
    channelId: string;
    userId: string;
    id: string;
    clientNonce: string;
    text: string;
    createdAt: Date;
  }): Promise<ChannelMessageRecord | null>;
}
