import * as z from "zod";
import { Id } from "./domain.js";

/** Browser sign-in destinations, not OAuth connections or connection records. */
export const COMPUTER_APPS = [
  {
    id: "gmail",
    name: "Gmail",
    description: "Email and conversations",
    category: "Communication",
    url: "https://mail.google.com/",
  },
  {
    id: "google-calendar",
    name: "Google Calendar",
    description: "Events and meetings",
    category: "Workspace",
    url: "https://calendar.google.com/",
  },
  {
    id: "google-drive",
    name: "Google Drive",
    description: "Files and documents",
    category: "Workspace",
    url: "https://drive.google.com/",
  },
  {
    id: "slack",
    name: "Slack",
    description: "Messages and channels",
    category: "Communication",
    url: "https://app.slack.com/",
  },
  {
    id: "notion",
    name: "Notion",
    description: "Notes and projects",
    category: "Workspace",
    url: "https://www.notion.so/",
  },
  {
    id: "github",
    name: "GitHub",
    description: "Repositories and issues",
    category: "Development",
    url: "https://github.com/",
  },
] as const;

export type ComputerAppId = (typeof COMPUTER_APPS)[number]["id"];
export const ComputerAppIdSchema = z.enum(COMPUTER_APPS.map((app) => app.id));

/** No custom URL, shell text, or host-computer surface can cross this boundary. */
export const OpenComputerAppInput = z.strictObject({
  botId: Id,
  appId: ComputerAppIdSchema,
});
