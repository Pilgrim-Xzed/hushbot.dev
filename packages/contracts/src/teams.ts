import * as z from "zod";
import { Id, IsoDate, TeamSchema } from "./domain.js";

export const TeamRoleSchema = z.enum(["owner", "member"]);
export type TeamRole = z.infer<typeof TeamRoleSchema>;

/** Management membership only; joined teams do not change bot or billing ownership. */
export const TeamSummarySchema = TeamSchema.extend({
  role: TeamRoleSchema,
  memberCount: z.number().int().min(1),
});
export type TeamSummary = z.infer<typeof TeamSummarySchema>;

/** A team-scoped opaque id, never an account number or an account id. */
export const TeamMemberSchema = z.object({
  id: Id,
  role: TeamRoleSchema,
  joinedAt: IsoDate,
  isYou: z.boolean(),
});
export type TeamMember = z.infer<typeof TeamMemberSchema>;

/** Only active metadata is listed; a raw invitation token is returned on creation only. */
export const TeamInviteSchema = z.object({
  id: Id,
  createdAt: IsoDate,
  expiresAt: IsoDate,
});
export type TeamInvite = z.infer<typeof TeamInviteSchema>;
export const TeamInviteTokenSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
