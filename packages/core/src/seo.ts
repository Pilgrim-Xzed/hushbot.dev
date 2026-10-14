import { createHash } from "node:crypto";
import type {
  SeoBindInput,
  SeoBinding,
  SeoChange,
  SeoCheck,
  SeoPrepareInput,
  SeoSource,
  SeoWorkspace,
} from "@hush/contracts";
import {
  SEO_FILE_BYTES_MAX,
  SEO_FILES_MAX,
  SEO_PATCH_BYTES_MAX,
  SeoBindInputSchema,
  SeoPathSchema,
  SeoPrepareInputSchema,
  SeoSourceShaSchema,
} from "@hush/contracts";
import { autopilotLockKey } from "./autopilot-service.js";
import { requireBot } from "./chat.js";
import { cmoTimeZone } from "./cmo-slots.js";
import type { ConnectionTokenDeps } from "./connections.js";
import { withFreshToken } from "./connections.js";
import { DeliveryError, ProviderUnavailableError } from "./errors.js";
import { tokenizeHtml } from "./html.js";
import type { RepoProvider, RepoSeoProvider } from "./integrations/repo-provider.js";
import { scheduleLock } from "./schedules.js";
import type { SecretRef } from "./secret-vault.js";
import type { SeoLiveVerifier } from "./seo-live.js";
import { SeoConflictError } from "./seo-repo.js";
import { getSeoSchedule, syncSeoSchedule } from "./seo-schedule.js";
export interface SeoDeps extends ConnectionTokenDeps {
  verifier?: SeoLiveVerifier;
}
export class SeoWorkflowError extends Error {
  constructor(
    readonly reason:
      | "binding"
      | "scope"
      | "stale"
      | "checks"
      | "paused"
      | "quota"
      | "review"
      | "connection"
      | "missing",
  ) {
    super("SEO work needs attention.");
    this.name = "SeoWorkflowError";
  }
}
const lockKey = (botId: string) => `seo:${botId}`;
const weekStart = (now: Date) => {
  const date = new Date(now);
  date.setUTCHours(0, 0, 0, 0);
  date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7));
  return date;
};
function mapping(binding: SeoBinding): SeoChange["repository"] {
  const { connectionId, repoId, fullName, baseBranch, siteRoot, siteUrl } = binding;
  return { connectionId, repoId, fullName, baseBranch, siteRoot, siteUrl };
}
function sameMapping(binding: SeoBinding, change: SeoChange): boolean {
  return JSON.stringify(mapping(binding)) === JSON.stringify(change.repository);
}
async function requireBinding(
  deps: Pick<SeoDeps, "repos">,
  userId: string,
  botId: string,
): Promise<SeoBinding> {
  await requireBot(deps, userId, botId);
  const row = await deps.repos.seo.binding(botId);
  if (!row || row.userId !== userId) throw new SeoWorkflowError("binding");
  return row.data;
}
async function providerCall<T>(
  deps: SeoDeps,
  userId: string,
  botId: string,
  connectionId: string,
  work: (provider: RepoProvider, seo: RepoSeoProvider, secret: SecretRef) => Promise<T>,
): Promise<T> {
  const row = await deps.repos.connections.findById(botId, connectionId);
  if (!row || row.userId !== userId) throw new SeoWorkflowError("connection");
  const provider = deps.providers.repo[row.provider];
  if (!provider?.seo) throw new ProviderUnavailableError();
  return withFreshToken(deps, row, async (_current, secret) =>
    work(provider, provider.seo as RepoSeoProvider, secret),
  );
}
export async function getSeoWorkspace(
  deps: Pick<SeoDeps, "repos" | "now">,
  userId: string,
  botId: string,
): Promise<SeoWorkspace> {
  await requireBot(deps, userId, botId);
  const row = await deps.repos.seo.binding(botId);
  const changes = await deps.repos.seo.changes(botId, 50);
  const schedule = await getSeoSchedule(deps, botId);
  const policy = await deps.repos.marketingAutopilot.find(botId);
  return {
    binding: row?.userId === userId ? row.data : null,
    changes: changes
      .filter((change) => change.userId === userId)
      .map(({ data }) => ({
        ...data,
        files: data.files.map(({ path }) => ({ path })),
      })),
    weeklyPrsUsed: await deps.repos.seo.autopilotReservations(botId, weekStart(deps.now())),
    schedule,
    defaultTimeZone: await cmoTimeZone(deps, botId),
    autopilotPaused: Boolean(
      policy?.pausedAt ||
        policy?.workPausedAt ||
        (schedule && !schedule.enabled) ||
        (row?.data.autopilot.enabled && !schedule),
    ),
  };
}
/** Full diff is loaded only when the owner opens this exact change. */
export async function getSeoChange(
  deps: Pick<SeoDeps, "repos">,
  userId: string,
  input: { botId: string; changeId: string },
): Promise<SeoChange> {
  return requireChange(deps, userId, input.botId, input.changeId);
}

export async function listSeoRepositories(
  deps: SeoDeps,
  userId: string,
  input: { botId: string; connectionId: string },
) {
  await requireBot(deps, userId, input.botId);
  return providerCall(deps, userId, input.botId, input.connectionId, (provider, _seo, secret) =>
    provider.listRepos(secret),
  );
}
export async function bindSeoRepository(
  deps: SeoDeps,
  userId: string,
  raw: SeoBindInput,
): Promise<SeoWorkspace> {
  const input = SeoBindInputSchema.parse(raw);
  await requireBot(deps, userId, input.botId);
  await deps.locks.withLock(lockKey(input.botId), async () => {
    const old = await deps.repos.seo.binding(input.botId);
    if ((old?.data.version ?? null) !== input.expectedVersion) throw new SeoConflictError();
    const repository = await providerCall(
      deps,
      userId,
      input.botId,
      input.connectionId,
      async (provider, seo, secret) => {
        const selected = (await provider.listRepos(secret)).find(
          (repo) => repo.id === input.repoId,
        );
        if (!selected) throw new DeliveryError("auth");
        await seo.readSource({
          connection: secret,
          repoId: input.repoId,
          ref: input.baseBranch,
          paths: [],
        });
        return selected;
      },
    );
    const now = deps.now().toISOString();
    const { expectedVersion: _version, ...values } = input;
    const data: SeoBinding = {
      ...values,
      fullName: repository.fullName,
      autopilot: { enabled: false, weeklyPrCap: 1 },
      version: (input.expectedVersion ?? 0) + 1,
      createdAt: old?.data.createdAt ?? now,
      updatedAt: now,
    };
    await syncSeoSchedule(deps, { userId, botId: input.botId, enabled: false });
    await deps.repos.seo.saveBinding({ userId, data }, input.expectedVersion);
  });
  return getSeoWorkspace(deps, userId, input.botId);
}
export async function configureSeoAutopilot(
  deps: Pick<SeoDeps, "repos" | "now" | "locks">,
  userId: string,
  input: {
    botId: string;
    enabled: boolean;
    weeklyPrCap: number;
    expectedVersion: number;
    timeZone?: string;
  },
): Promise<SeoWorkspace> {
  if (!Number.isInteger(input.weeklyPrCap) || input.weeklyPrCap < 1 || input.weeklyPrCap > 5)
    throw new SeoWorkflowError("quota");
  await deps.locks.withLock(lockKey(input.botId), async () => {
    const old = await requireBinding(deps, userId, input.botId);
    if (old.version !== input.expectedVersion) throw new SeoConflictError();
    await syncSeoSchedule(deps, {
      userId,
      botId: input.botId,
      enabled: input.enabled,
      ...(input.timeZone ? { timeZone: input.timeZone } : {}),
    });
    await deps.repos.seo.saveBinding(
      {
        userId,
        data: {
          ...old,
          autopilot: { enabled: input.enabled, weeklyPrCap: input.weeklyPrCap },
          version: old.version + 1,
          updatedAt: deps.now().toISOString(),
        },
      },
      old.version,
    );
  });
  return getSeoWorkspace(deps, userId, input.botId);
}
function inScope(path: string, root: string): boolean {
  if (!SeoPathSchema.safeParse(path).success || (root && !path.startsWith(`${root}/`)))
    return false;
  const relative = root ? path.slice(root.length + 1) : path;
  if (
    relative
      .split("/")
      .some(
        (part) =>
          part.startsWith(".") ||
          /^(?:node_modules|vendor|auth|api|secrets?|credentials?)$/i.test(part),
      )
  )
    return false;
  if (
    /(?:^|\/)(?:package(?:-lock)?\.json|(?:pnpm|yarn|bun)\.lock.*|.*\.(?:pem|key|p12|env))$/i.test(
      relative,
    )
  )
    return false;
  return (
    /\.(?:html?|json|xml|md|mdx|astro|tsx?|jsx?)$/i.test(relative) ||
    /(?:^|\/)robots\.txt$/i.test(relative)
  );
}
export async function readSeoSource(
  deps: SeoDeps,
  userId: string,
  input: { botId: string; paths?: string[]; sourceSha?: string },
): Promise<SeoSource> {
  const binding = await requireBinding(deps, userId, input.botId);
  const paths = input.paths ?? [];
  const readable = (path: string) =>
    inScope(path, binding.siteRoot) ||
    (/^(?:AGENTS\.md|README\.md|package\.json|pnpm-workspace\.yaml|(?:[^./][^/]*\/)*package\.json)$/.test(
      path,
    ) &&
      SeoPathSchema.safeParse(path).success);
  if (paths.length > SEO_FILES_MAX || paths.some((path) => !readable(path)))
    throw new SeoWorkflowError("scope");
  if (input.sourceSha && !SeoSourceShaSchema.safeParse(input.sourceSha).success)
    throw new SeoWorkflowError("stale");
  return providerCall(
    deps,
    userId,
    input.botId,
    binding.connectionId,
    async (_provider, seo, secret) => {
      const source = await seo.readSource({
        connection: secret,
        repoId: binding.repoId,
        ref: input.sourceSha ?? binding.baseBranch,
        paths,
      });
      return { ...source, paths: source.paths.filter(readable) };
    },
  );
}
function stripRoutineMetadata(html: string): string | null {
  // Dynamic, executable, foreign and raw-text contexts always require review.
  // This intentionally covers only simple static head metadata, not templates.
  if (
    /<(?:script|style|template|textarea|noscript|svg|math|iframe|object|embed|xmp|plaintext|noframes|noembed)\b|<!--|<\?|<%|[{}]|\[\[/i.test(
      html,
    )
  )
    return null;
  let heads = 0;
  let closedHeads = 0;
  let actualTitles = 0;
  let closedTitles = 0;
  let actualDescriptions = 0;
  let inHead = false;
  for (const token of tokenizeHtml(html)) {
    if (token.type === "open") {
      if (token.name === "head") {
        if (inHead || token.selfClosing) return null;
        heads += 1;
        inHead = true;
      }
      if (token.name === "title") {
        if (!inHead || token.selfClosing || Object.keys(token.attrs).length > 0) return null;
        actualTitles += 1;
      }
      if (token.name === "meta" && token.attrs.name?.toLowerCase() === "description") {
        if (!inHead) return null;
        actualDescriptions += 1;
      }
    } else if (token.type === "close") {
      if (token.name === "title") {
        if (!inHead) return null;
        closedTitles += 1;
      }
      if (token.name === "head") {
        if (!inHead) return null;
        closedHeads += 1;
        inHead = false;
      }
    }
  }
  if (
    heads !== 1 ||
    closedHeads !== 1 ||
    inHead ||
    actualTitles !== 1 ||
    closedTitles !== 1 ||
    actualDescriptions > 1
  )
    return null;
  let titles = 0;
  let descriptions = 0;
  const stripped = html
    .replace(/(<title\s*>)[^<]*(<\/title\s*>)/gi, (_match: string, open: string, close: string) => {
      titles += 1;
      return `${open}__value__${close}`;
    })
    .replace(
      /<meta\s+(?:name\s*=\s*["']description["']\s+content\s*=\s*["'][^"'<>]*["']|content\s*=\s*["'][^"'<>]*["']\s+name\s*=\s*["']description["'])\s*\/?\s*>/gi,
      (tag: string) => {
        descriptions += 1;
        return tag.replace(
          /(content\s*=\s*)(["'])[^"'<>]*\2/i,
          (_match: string, prefix: string, quote: string) => `${prefix}${quote}__value__${quote}`,
        );
      },
    );
  // Regex matches inside attributes are not actual metadata. Both views must agree.
  return titles === actualTitles && descriptions === actualDescriptions ? stripped : null;
}
function validateChanges(files: SeoChange["files"]): {
  checks: SeoCheck[];
  risk: SeoChange["risk"];
} {
  const checks: SeoCheck[] = [
    { id: "scope", status: "passed", label: "Repository scope checked" },
    { id: "size", status: "passed", label: "Change size checked" },
  ];
  let routine = true;
  for (const file of files) {
    if (file.path.endsWith(".json")) {
      try {
        JSON.parse(file.after);
      } catch {
        throw new SeoWorkflowError("checks");
      }
      if (!checks.some((check) => check.id === "json"))
        checks.push({ id: "json", status: "passed", label: "JSON syntax checked" });
    }
    const before = file.before === null ? null : stripRoutineMetadata(file.before);
    const after = stripRoutineMetadata(file.after);
    if (
      !/\.html?$/i.test(file.path) ||
      before === null ||
      after !== before ||
      !/<title\b[^>]*>[^<]+<\/title\s*>/i.test(file.after)
    )
      routine = false;
  }
  if (routine)
    checks.push({
      id: "html",
      status: "passed",
      label: "Only existing title or description values changed",
    });
  checks.push(
    { id: "build", status: "not_run", label: "Application build has not run" },
    { id: "ci", status: "pending", label: "Repository checks pending" },
  );
  return { checks, risk: routine ? "routine" : "review_required" };
}
export async function prepareSeoChange(
  deps: SeoDeps,
  userId: string,
  raw: SeoPrepareInput,
): Promise<SeoChange> {
  const input = SeoPrepareInputSchema.parse(raw);
  return deps.locks.withLock(lockKey(input.botId), async () => {
    const binding = await requireBinding(deps, userId, input.botId);
    if (
      new Set(input.files.map((file) => file.path)).size !== input.files.length ||
      input.files.some(
        (file) =>
          !inScope(file.path, binding.siteRoot) ||
          Buffer.byteLength(file.content) > SEO_FILE_BYTES_MAX,
      ) ||
      input.files.reduce((sum, file) => sum + Buffer.byteLength(file.content), 0) >
        SEO_PATCH_BYTES_MAX
    )
      throw new SeoWorkflowError("scope");
    const source = await readSeoSource(deps, userId, {
      botId: input.botId,
      paths: input.files.map((file) => file.path),
    });
    if (source.sourceSha !== input.sourceSha) throw new SeoWorkflowError("stale");
    const files = input.files.map((file) => ({
      path: file.path,
      before: source.files.find((old) => old.path === file.path)?.content ?? null,
      after: file.content,
    }));
    if (files.every((file) => file.before === file.after)) throw new SeoWorkflowError("checks");
    if (
      files.reduce(
        (sum, file) => sum + Buffer.byteLength(file.before ?? "") + Buffer.byteLength(file.after),
        0,
      ) > SEO_PATCH_BYTES_MAX
    )
      throw new SeoWorkflowError("scope");
    const { checks, risk } = validateChanges(files);
    const dedupe = createHash("sha256")
      .update(
        JSON.stringify({
          botId: input.botId,
          repository: mapping(binding),
          sourceSha: input.sourceSha,
          files,
          expectations: input.expectations,
        }),
      )
      .digest("hex");
    const id = `seo-${dedupe.slice(0, 32)}`;
    const known = await deps.repos.seo.change(input.botId, id);
    if (known) return known.data;
    const now = deps.now().toISOString();
    let liveBaseline: SeoChange["liveBaseline"] = "unavailable";
    if (deps.verifier && input.expectations.length > 0) {
      try {
        const baseline = await deps.verifier.verify(binding.siteUrl, input.expectations);
        liveBaseline =
          baseline === true ? "already_matches" : baseline === false ? "different" : "unavailable";
      } catch {
        /* no baseline proof */
      }
    }
    const data: SeoChange = {
      id,
      botId: input.botId,
      repository: mapping(binding),
      bindingVersion: binding.version,
      risk,
      title: input.title,
      summary: input.summary,
      sourceSha: input.sourceSha,
      branch: `hush/seo-${dedupe.slice(0, 24)}`,
      files,
      checks,
      expectations: input.expectations,
      liveBaseline,
      status: "prepared",
      blockedReason: null,
      pullRequest: null,
      mergeSha: null,
      deploymentUrl: null,
      autopilotReservedAt: null,
      approval: null,
      deliveryAttempts: 0,
      nextAttemptAt: null,
      lastCheckedAt: null,
      createdAt: now,
      updatedAt: now,
      version: 1,
    };
    await deps.repos.seo.createChange({ userId, data });
    return data;
  });
}
async function update(
  deps: Pick<SeoDeps, "repos" | "now">,
  userId: string,
  old: SeoChange,
  patch: Partial<SeoChange>,
): Promise<SeoChange> {
  const data = { ...old, ...patch, version: old.version + 1, updatedAt: deps.now().toISOString() };
  await deps.repos.seo.updateChange({ userId, data }, old.version);
  return data;
}
async function requireChange(
  deps: Pick<SeoDeps, "repos">,
  userId: string,
  botId: string,
  id: string,
): Promise<SeoChange> {
  await requireBot(deps, userId, botId);
  const row = await deps.repos.seo.change(botId, id);
  if (!row || row.userId !== userId) throw new SeoWorkflowError("missing");
  return row.data;
}
export async function openSeoPullRequest(
  deps: SeoDeps,
  userId: string,
  input: {
    botId: string;
    changeId: string;
    expectedVersion: number;
    authority: "owner" | "autopilot";
    background?: boolean;
  },
): Promise<SeoChange> {
  return deps.locks.withLock(autopilotLockKey(input.botId), () =>
    deps.locks.withLock(lockKey(input.botId), () =>
      deps.locks.withLock(scheduleLock(input.botId), async () => {
        let change = await requireChange(deps, userId, input.botId, input.changeId);
        if (change.pullRequest) return change;
        if (change.version !== input.expectedVersion) throw new SeoConflictError();
        const binding = await requireBinding(deps, userId, input.botId);
        if (input.background) {
          const policy = await deps.repos.marketingAutopilot.find(input.botId);
          if (policy?.pausedAt || policy?.workPausedAt) throw new SeoWorkflowError("paused");
        }
        if (!sameMapping(binding, change)) return update(deps, userId, change, { status: "stale" });
        if (
          change.status === "stale" ||
          (change.status === "blocked" && change.blockedReason !== "provider")
        )
          throw new SeoWorkflowError("stale");
        if (input.authority === "autopilot") {
          const policy = await deps.repos.marketingAutopilot.find(input.botId);
          const schedule = await getSeoSchedule(deps, input.botId);
          if (
            !binding.autopilot.enabled ||
            !schedule?.enabled ||
            policy?.pausedAt ||
            policy?.workPausedAt
          )
            throw new SeoWorkflowError("paused");
          if (change.risk !== "routine") throw new SeoWorkflowError("review");
          if (
            !change.autopilotReservedAt ||
            new Date(change.autopilotReservedAt) < weekStart(deps.now())
          ) {
            if (
              (await deps.repos.seo.autopilotReservations(input.botId, weekStart(deps.now()))) >=
              binding.autopilot.weeklyPrCap
            )
              throw new SeoWorkflowError("quota");
            change = await update(deps, userId, change, {
              autopilotReservedAt: deps.now().toISOString(),
            });
          }
        }
        if (change.deliveryAttempts >= 3) throw new SeoWorkflowError("checks");
        change = await update(deps, userId, change, {
          approval: change.approval ?? { authority: input.authority, at: deps.now().toISOString() },
          deliveryAttempts: change.deliveryAttempts + 1,
          nextAttemptAt: new Date(deps.now().getTime() + 300_000).toISOString(),
        });
        try {
          return await providerCall(
            deps,
            userId,
            input.botId,
            change.repository.connectionId,
            async (provider, seo, secret) => {
              const recovered = await seo.recoverPullRequest?.({
                connection: secret,
                repoId: change.repository.repoId,
                base: change.repository.baseBranch,
                expectedBaseSha: change.sourceSha,
                branch: change.branch,
                message: change.title,
                files: change.files.map((file) => ({ path: file.path, content: file.after })),
              });
              if (recovered) {
                if (recovered.fullName !== change.repository.fullName)
                  throw new DeliveryError("provider");
                return update(deps, userId, change, {
                  status: "pr_open",
                  blockedReason: null,
                  nextAttemptAt: null,
                  pullRequest: {
                    number: recovered.number,
                    headSha: recovered.headSha,
                    url: `https://github.com/${recovered.fullName}/pull/${recovered.number}`,
                  },
                });
              }
              const latest = await seo.readSource({
                connection: secret,
                repoId: change.repository.repoId,
                ref: change.repository.baseBranch,
                paths: [],
              });
              let receipt: { headSha: string };
              try {
                receipt = await seo.commitFiles({
                  connection: secret,
                  repoId: change.repository.repoId,
                  base: change.repository.baseBranch,
                  expectedBaseSha: change.sourceSha,
                  branch: change.branch,
                  message: change.title,
                  files: change.files.map((file) => ({ path: file.path, content: file.after })),
                });
              } catch (error) {
                if (latest.sourceSha !== change.sourceSha)
                  return update(deps, userId, change, { status: "stale" });
                throw error;
              }
              let pr: { number: number; headSha: string; fullName: string };
              try {
                pr = await provider.openPullRequest({
                  connection: secret,
                  repoId: change.repository.repoId,
                  head: change.branch,
                  base: change.repository.baseBranch,
                  title: change.title,
                  body: `${change.summary}\n\nPrepared by Hush. Application build has not run. Review changes and required repository checks before merging.`,
                  idempotencyKey: change.id,
                  draft: true,
                  expectedBaseSha: change.sourceSha,
                  expectedHeadSha: receipt.headSha,
                });
              } catch (error) {
                if (latest.sourceSha !== change.sourceSha)
                  return update(deps, userId, change, { status: "stale" });
                throw error;
              }
              if (pr.headSha !== receipt.headSha || pr.fullName !== change.repository.fullName)
                throw new DeliveryError("provider");
              return update(deps, userId, change, {
                status: "pr_open",
                blockedReason: null,
                nextAttemptAt: null,
                pullRequest: {
                  number: pr.number,
                  url: `https://github.com/${pr.fullName}/pull/${pr.number}`,
                  headSha: pr.headSha,
                },
              });
            },
          );
        } catch {
          return update(deps, userId, change, { status: "blocked", blockedReason: "provider" });
        }
      }),
    ),
  );
}
export async function resumeSeoChange(
  deps: SeoDeps,
  userId: string,
  input: { botId: string; changeId: string },
): Promise<SeoChange> {
  const change = await requireChange(deps, userId, input.botId, input.changeId);
  if (change.pullRequest) return refreshSeoChange(deps, userId, { ...input, background: true });
  if (
    !change.approval ||
    change.deliveryAttempts >= 3 ||
    change.status === "stale" ||
    (change.nextAttemptAt && Date.parse(change.nextAttemptAt) > deps.now().getTime())
  )
    return change;
  const policy = await deps.repos.marketingAutopilot.find(input.botId);
  if (policy?.pausedAt || policy?.workPausedAt) return snoozeSeoChange(deps, userId, change);
  try {
    return await openSeoPullRequest(deps, userId, {
      ...input,
      expectedVersion: change.version,
      authority: change.approval.authority,
      background: true,
    });
  } catch {
    return snoozeSeoChange(deps, userId, change);
  }
}
async function snoozeSeoChange(
  deps: SeoDeps,
  userId: string,
  change: SeoChange,
): Promise<SeoChange> {
  return deps.locks.withLock(lockKey(change.botId), async () => {
    const current = await requireChange(deps, userId, change.botId, change.id);
    return update(deps, userId, current, {
      lastCheckedAt: deps.now().toISOString(),
      nextAttemptAt: new Date(deps.now().getTime() + 300_000).toISOString(),
    });
  });
}
export async function refreshSeoChange(
  deps: SeoDeps,
  userId: string,
  input: { botId: string; changeId: string; background?: boolean },
): Promise<SeoChange> {
  return deps.locks.withLock(lockKey(input.botId), async () => {
    const change = await requireChange(deps, userId, input.botId, input.changeId);
    if (!change.pullRequest || ["verified", "stale", "blocked"].includes(change.status))
      return change;
    if (input.background) {
      const policy = await deps.repos.marketingAutopilot.find(input.botId);
      if (policy?.workPausedAt || policy?.pausedAt)
        return update(deps, userId, change, { lastCheckedAt: deps.now().toISOString() });
      if (change.lastCheckedAt && Date.parse(change.lastCheckedAt) > deps.now().getTime() - 300_000)
        return change;
    }
    try {
      return await providerCall(
        deps,
        userId,
        input.botId,
        change.repository.connectionId,
        async (_provider, seo, secret) => {
          const actual = await seo.inspectPullRequest(
            secret,
            change.repository.repoId,
            change.pullRequest?.number ?? 0,
          );
          const lastCheckedAt = deps.now().toISOString();
          if (actual.headSha !== change.pullRequest?.headSha)
            return update(deps, userId, change, { status: "stale", lastCheckedAt });
          const checks = change.checks.map((check) =>
            check.id === "ci"
              ? {
                  ...check,
                  status: actual.checks === "unavailable" ? ("not_run" as const) : actual.checks,
                  label:
                    actual.checks === "unavailable"
                      ? "Repository checks unavailable"
                      : "Observed repository checks",
                }
              : check,
          );
          if (actual.state === "closed")
            return update(deps, userId, change, {
              status: "blocked",
              blockedReason: "closed",
              checks,
              lastCheckedAt,
            });
          if (actual.state !== "merged" || !actual.mergeSha)
            return update(deps, userId, change, {
              status: "pr_open",
              checks,
              lastCheckedAt,
              blockedReason: actual.checks === "failed" ? "checks" : null,
            });
          let status: SeoChange["status"] = "merged";
          let deploymentUrl: string | null = null;
          if (
            actual.deployment?.sha === actual.mergeSha &&
            new URL(actual.deployment.url).origin === new URL(change.repository.siteUrl).origin
          ) {
            status = "deployed";
            deploymentUrl = actual.deployment.url;
          }
          if (
            status === "deployed" &&
            deps.verifier &&
            change.expectations.length > 0 &&
            change.liveBaseline === "different"
          ) {
            const result = await deps.verifier.verify(
              change.repository.siteUrl,
              change.expectations,
            );
            checks.push({
              id: "live",
              status: result === true ? "passed" : "pending",
              label:
                result === true
                  ? "Changes verified on the live website"
                  : "Waiting for changes on the live website",
            });
            if (result === true) status = "verified";
          }
          return update(deps, userId, change, {
            status,
            checks: checks.filter(
              (check, index, array) =>
                check.id !== "live" ||
                index === array.findLastIndex((entry) => entry.id === "live"),
            ),
            mergeSha: actual.mergeSha,
            deploymentUrl,
            lastCheckedAt,
            blockedReason: null,
          });
        },
      );
    } catch {
      return update(deps, userId, change, {
        lastCheckedAt: deps.now().toISOString(),
        blockedReason: "connection",
      });
    }
  });
}
export async function pollSeoChanges(
  deps: SeoDeps,
  input: { limit?: number } = {},
): Promise<number> {
  const rows = await deps.repos.seo.pending(
    new Date(deps.now().getTime() - 300_000),
    Math.min(20, Math.max(1, input.limit ?? 5)),
  );
  for (const row of rows)
    await resumeSeoChange(deps, row.userId, { botId: row.data.botId, changeId: row.data.id });
  return rows.length;
}
