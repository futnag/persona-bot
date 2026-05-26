import type { DiscordConfig } from "../config/loadConfig.js";
import { DiscordApproval } from "./discord.js";
import type { IApproval } from "./types.js";

export type { ApprovalRequest, ApprovalResult, ApprovalVerdict, IApproval } from "./types.js";
export { DiscordApproval, DiscordWebhookNotifier } from "./discord.js";
export { MockApproval } from "./mock.js";

export function createApproval(cfg: DiscordConfig): IApproval {
  return new DiscordApproval(cfg);
}
