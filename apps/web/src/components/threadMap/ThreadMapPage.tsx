import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { filterVisibleThreadListThreads } from "@t3tools/client-runtime/state/thread-list";
import { resolveThreadPullRequestBadge } from "@t3tools/client-runtime/thread-pull-requests";
import { useNavigate } from "@tanstack/react-router";
import { part, plural, T, useGT, useMessages } from "gt-react";
import { ArrowLeftIcon, ArrowUpIcon, BotIcon, PlusIcon } from "lucide-react";
import { useState, type FormEvent } from "react";

import { useComposerDraftStore } from "~/composerDraftStore";
import { isElectron } from "~/env";
import { useHandleNewThread } from "~/hooks/useHandleNewThread";
import { useNowMinute } from "~/hooks/useNowMinute";
import type { MessageResolver } from "~/i18n/messages";
import { cn } from "~/lib/utils";
import { useDelegatedUnderParent, useQuietThreadShells } from "~/state/entities";
import { useOlderSettledShelf, useOlderSettledShelfGrowth } from "~/state/olderSettledShelf";
import { buildThreadRouteParams } from "~/threadRoutes";
import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";
import { ChangeRequestStatusIcon } from "../ThreadStatusIndicators";
import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "../ui/empty";
import { Input } from "../ui/input";
import { SidebarInset } from "../ui/sidebar";
import { ToggleGroup, ToggleGroupItem } from "../ui/toggle-group";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { ThreadMapCanvas } from "./ThreadMapCanvas";
import {
  buildMapAreas,
  buildMapLinks,
  buildOrchestratorPrompt,
  DEFAULT_ORCHESTRATOR_QUESTION,
  mapThreadMatchesQuery,
  resolveRecentBucket,
  summarizeMapArea,
  type MapArea,
  type MapThread,
  type RecentBucket,
} from "./threadMap.logic";

const ORCHESTRATORS_STORAGE_KEY = "t3code:thread-map:orchestrators";
const RECENT_PAGE_SIZE = 60;
const SETTLED_PREVIEW_SIZE = 8;
/** Settled threads the map reads in; older ones stay on the server until asked for. */
const MAP_SETTLED_COUNT = 400;

/** Which thread answers for each area, remembered per browser. */
function readOrchestrators(): Record<string, string> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(ORCHESTRATORS_STORAGE_KEY) ?? "{}");
    return typeof parsed === "object" && parsed !== null ? (parsed as Record<string, string>) : {};
  } catch {
    return {};
  }
}

function rememberOrchestrator(areaKey: string, threadId: string) {
  try {
    localStorage.setItem(
      ORCHESTRATORS_STORAGE_KEY,
      JSON.stringify({ ...readOrchestrators(), [areaKey]: threadId }),
    );
  } catch {
    // Without storage the next question starts a fresh orchestrator thread.
  }
}

type GT = ReturnType<typeof useGT>;

function subagentCountLabel(count: number, gt: GT) {
  return gt`${plural(
    { count },
    { one: part`${{ count }} subagent`, other: part`${{ count }} subagents` },
  )}`;
}

function pullRequestCountLabel(count: number, gt: GT) {
  return gt`${plural({ count }, { one: part`${{ count }} PR`, other: part`${{ count }} PRs` })}`;
}

function describeMapThread(thread: MapThread, nowMs: number, gt: GT, m: MessageResolver) {
  const updated = formatRelativeTimeLabel(thread.shell.updatedAt, m, nowMs);
  const parts = [
    thread.open
      ? gt({
          context: "thread that is not settled, then when it last changed",
        })`Open, ${{ updated }}`
      : gt({
          context: "thread that is settled, then when it last changed",
        })`Settled, ${{ updated }}`,
  ];
  if (thread.subagents > 0) parts.push(subagentCountLabel(thread.subagents, gt));
  if (thread.shell.pullRequests.length > 0) {
    parts.push(pullRequestCountLabel(thread.shell.pullRequests.length, gt));
  }
  return parts.join(" · ");
}

export function ThreadMapPage() {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const allThreads = useQuietThreadShells();
  const delegatedUnderParent = useDelegatedUnderParent();
  const nowMinute = useNowMinute();
  const nowMs = Date.parse(`${nowMinute}:00.000Z`);
  const { handleNewThread, defaultProjectRef } = useHandleNewThread();
  const [selectedAreaKey, setSelectedAreaKey] = useState<string | null>(null);
  const [hoveredThreadKey, setHoveredThreadKey] = useState<string | null>(null);
  const [queryInput, setQueryInput] = useState("");
  const query = queryInput.trim().toLowerCase();

  const visibleThreads = filterVisibleThreadListThreads(allThreads, { delegatedUnderParent });
  const environmentIds = [...new Set(allThreads.map((thread) => thread.environmentId))].toSorted();
  const olderSettledShelf = useOlderSettledShelf({
    scopes: environmentIds.map((environmentId) => ({ environmentId, projectIds: null })),
    expanded: true,
    visibleCount: MAP_SETTLED_COUNT,
  });
  useOlderSettledShelfGrowth(
    olderSettledShelf,
    visibleThreads.filter(
      (thread) => thread.settledOverride === "settled" && olderSettledShelf.isListed(thread),
    ),
  );
  const unloadedCount = olderSettledShelf.unloadedCount(visibleThreads);
  const areas = buildMapAreas(
    visibleThreads,
    allThreads,
    gt({ context: "threads that are in no thread group" })`Ungrouped`,
  );
  const threadCount = visibleThreads.length;
  const areaCount = areas.length;
  const links = buildMapLinks(areas);
  const selectedArea = areas.find((area) => area.key === selectedAreaKey) ?? null;
  const openCount = areas.reduce((total, area) => total + area.openCount, 0);
  const matchedThreadKeys =
    query === ""
      ? null
      : new Set(
          areas.flatMap((area) =>
            area.threads
              .filter((thread) => mapThreadMatchesQuery(thread, area.title, query))
              .map((thread) => thread.key),
          ),
        );

  const openThread = (thread: MapThread) =>
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(scopeThreadRef(thread.shell.environmentId, thread.shell.id)),
    });

  const startThread = (area: MapArea, prompt?: string) => {
    const latest = area.threads.toSorted((left, right) =>
      right.shell.updatedAt.localeCompare(left.shell.updatedAt),
    )[0];
    const projectRef = latest
      ? scopeProjectRef(latest.shell.environmentId, latest.shell.projectId)
      : defaultProjectRef;
    if (!projectRef) return Promise.resolve(null);
    return handleNewThread(projectRef, {
      ...(prompt === undefined ? {} : { prompt }),
      ...(area.group === null ? {} : { group: area.group }),
    });
  };

  const askOrchestrator = async (area: MapArea, question: string) => {
    const orchestratorId = readOrchestrators()[area.key];
    const existing = area.threads.find((thread) => thread.shell.id === orchestratorId);
    if (existing) {
      useComposerDraftStore
        .getState()
        .setPrompt(scopeThreadRef(existing.shell.environmentId, existing.shell.id), question);
      openThread(existing);
      return;
    }
    const started = await startThread(area, buildOrchestratorPrompt(area, question));
    if (started) rememberOrchestrator(area.key, started.threadId);
  };

  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      <WorkspacePageHeader electron={isElectron} className="bg-background">
        <h1 className="truncate font-medium text-sm">
          <T context="page title, a map of threads">Map</T>
        </h1>
        <span className="truncate text-muted-foreground text-xs">
          {gt`${{ openCount }} open · ${plural(
            { threadCount },
            { one: part`${{ threadCount }} thread`, other: part`${{ threadCount }} threads` },
          )} in ${plural(
            { areaCount },
            { one: part`${{ areaCount }} area`, other: part`${{ areaCount }} areas` },
          )}`}
          {unloadedCount > 0 ? ` · ${gt`${{ unloadedCount }} older settled not shown`}` : ""}
        </span>
        <div className="ms-auto flex items-center gap-1.5 [-webkit-app-region:no-drag]">
          <Input
            size="sm"
            type="search"
            aria-label={gt`Find a thread or pull request`}
            placeholder={gt`Find a thread or PR`}
            className="w-56"
            value={queryInput}
            onChange={(event) => setQueryInput(event.target.value)}
          />
        </div>
      </WorkspacePageHeader>
      {visibleThreads.length === 0 ? (
        <Empty>
          <EmptyHeader>
            <EmptyTitle>
              <T>No threads yet</T>
            </EmptyTitle>
            <EmptyDescription>
              <T>Threads show up here, sorted by thread group, once you start some.</T>
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <div className="flex min-h-0 flex-1">
          <ThreadMapCanvas
            areas={areas}
            links={links}
            selectedAreaKey={selectedAreaKey}
            hoveredThreadKey={hoveredThreadKey}
            matchedThreadKeys={matchedThreadKeys}
            describeThread={(thread) => describeMapThread(thread, nowMs, gt, m)}
            onSelectArea={setSelectedAreaKey}
            onHoverThread={setHoveredThreadKey}
            onOpenThread={openThread}
            onNewThread={(area) => void startThread(area)}
          />
          <aside className="hidden w-96 shrink-0 flex-col border-s bg-card md:flex">
            {selectedArea ? (
              <AreaPanel
                key={selectedArea.key}
                area={selectedArea}
                nowMs={nowMs}
                matchedThreadKeys={matchedThreadKeys}
                hoveredThreadKey={hoveredThreadKey}
                orchestratorThreadId={readOrchestrators()[selectedArea.key] ?? null}
                onBack={() => setSelectedAreaKey(null)}
                onHoverThread={setHoveredThreadKey}
                onOpenThread={openThread}
                onNewThread={() => void startThread(selectedArea)}
                onAsk={(question) => void askOrchestrator(selectedArea, question)}
              />
            ) : (
              <RecentPanel
                areas={areas}
                nowMs={nowMs}
                matchedThreadKeys={matchedThreadKeys}
                hoveredThreadKey={hoveredThreadKey}
                onHoverThread={setHoveredThreadKey}
                onOpenThread={openThread}
              />
            )}
          </aside>
        </div>
      )}
    </SidebarInset>
  );
}

function PanelSectionLabel({ children }: { children: string }) {
  return (
    <div className="px-2.5 pt-3 pb-1 font-medium text-secondary-label text-xs">{children}</div>
  );
}

function MapThreadRow({
  thread,
  colorClassName,
  meta,
  nowMs,
  highlighted,
  onHoverThread,
  onOpenThread,
}: {
  thread: MapThread;
  colorClassName: string;
  meta: string;
  nowMs: number;
  highlighted: boolean;
  onHoverThread: (threadKey: string | null) => void;
  onOpenThread: (thread: MapThread) => void;
}) {
  const m = useMessages();
  const pullRequestBadge = resolveThreadPullRequestBadge(thread.shell.pullRequests);
  return (
    <button
      type="button"
      className={cn(
        "flex w-full min-w-0 items-center gap-2.5 rounded-md px-2.5 py-1.5 text-start outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
        highlighted && "bg-accent",
      )}
      onPointerEnter={() => onHoverThread(thread.key)}
      onPointerLeave={() => onHoverThread(null)}
      onClick={() => onOpenThread(thread)}
    >
      <span
        aria-hidden="true"
        className={cn(
          "size-2 shrink-0 rounded-full bg-current",
          colorClassName,
          !thread.open && "opacity-30",
        )}
      />
      <span className="flex min-w-0 flex-1 flex-col">
        <span
          className={cn(
            "truncate text-sm",
            thread.open ? "font-medium text-foreground" : "text-foreground/75",
          )}
        >
          {thread.shell.title}
        </span>
        {meta === "" ? null : <span className="truncate text-secondary-label text-xs">{meta}</span>}
      </span>
      {thread.attention === "needs" ? (
        <Badge variant="warning" size="sm">
          <T>Needs you</T>
        </Badge>
      ) : thread.attention === "failed" ? (
        <Badge variant="error" size="sm">
          <T context="thread whose last run failed">Failed</T>
        </Badge>
      ) : thread.attention === "working" ? (
        <Badge variant="info" size="sm">
          <T context="thread with an agent running">Working</T>
        </Badge>
      ) : null}
      {pullRequestBadge ? (
        <span className="shrink-0 text-secondary-label">
          {pullRequestBadge.state === null ? (
            <PullRequestGlyph.pullRequest className="size-3.5" />
          ) : (
            <ChangeRequestStatusIcon
              state={pullRequestBadge.state === "draft" ? "open" : pullRequestBadge.state}
              isDraft={pullRequestBadge.state === "draft"}
              className="size-3.5"
            />
          )}
        </span>
      ) : null}
      <span className="shrink-0 text-secondary-label text-xs tabular-nums">
        {formatRelativeTimeLabel(thread.shell.updatedAt, m, nowMs)}
      </span>
    </button>
  );
}

function threadRowMeta(thread: MapThread, areaTitle: string | null, gt: GT) {
  const parts: string[] = [];
  if (areaTitle !== null) parts.push(areaTitle);
  if (thread.subagents > 0) parts.push(subagentCountLabel(thread.subagents, gt));
  if (thread.shell.pullRequests.length > 0) {
    parts.push(pullRequestCountLabel(thread.shell.pullRequests.length, gt));
  }
  return parts.join(" · ");
}

function RecentPanel({
  areas,
  nowMs,
  matchedThreadKeys,
  hoveredThreadKey,
  onHoverThread,
  onOpenThread,
}: {
  areas: ReadonlyArray<MapArea>;
  nowMs: number;
  matchedThreadKeys: ReadonlySet<string> | null;
  hoveredThreadKey: string | null;
  onHoverThread: (threadKey: string | null) => void;
  onOpenThread: (thread: MapThread) => void;
}) {
  const gt = useGT();
  const [filter, setFilter] = useState<"all" | "open">("all");
  const [limit, setLimit] = useState(RECENT_PAGE_SIZE);
  const areaByKey = new Map(areas.map((area) => [area.key, area]));
  const threads = areas
    .flatMap((area) => area.threads)
    .filter(
      (thread) =>
        (filter === "all" || thread.open) &&
        (matchedThreadKeys === null || matchedThreadKeys.has(thread.key)),
    )
    .toSorted((left, right) => right.shell.updatedAt.localeCompare(left.shell.updatedAt));
  const shown = threads.slice(0, limit);
  const buckets: Array<{ bucket: RecentBucket; threads: MapThread[] }> = [];
  for (const thread of shown) {
    const bucket = resolveRecentBucket(thread.shell.updatedAt, nowMs);
    const last = buckets[buckets.length - 1];
    if (last && last.bucket === bucket) last.threads.push(thread);
    else buckets.push({ bucket, threads: [thread] });
  }
  const bucketLabels: Record<RecentBucket, string> = {
    today: gt`Today`,
    yesterday: gt`Yesterday`,
    week: gt`This week`,
    month: gt`Last 30 days`,
    older: gt({ context: "threads last changed more than 30 days ago" })`Older`,
  };
  const moreCount = Math.min(RECENT_PAGE_SIZE, threads.length - shown.length);

  return (
    <>
      <div className="flex h-11 shrink-0 items-center gap-2 border-b px-3">
        <h2 className="font-medium text-sm">
          <T context="heading above recently changed threads">Recent</T>
        </h2>
        <span className="text-muted-foreground text-xs tabular-nums">{threads.length}</span>
        <div className="ms-auto">
          <ToggleGroup
            aria-label={gt`Filter recent threads`}
            size="xs"
            value={[filter]}
            onValueChange={(next) => {
              const value = next[0];
              if (value === "all" || value === "open") setFilter(value);
            }}
          >
            <ToggleGroupItem value="all">
              <T context="filter showing every thread">All</T>
            </ToggleGroupItem>
            <ToggleGroupItem value="open">
              <T context="filter showing threads that are not settled">Open</T>
            </ToggleGroupItem>
          </ToggleGroup>
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-3">
        {threads.length === 0 ? (
          <p className="px-2.5 pt-4 text-muted-foreground text-sm">
            <T>No threads match.</T>
          </p>
        ) : null}
        {buckets.map((bucket) => (
          <section key={bucket.bucket}>
            <PanelSectionLabel>{bucketLabels[bucket.bucket]}</PanelSectionLabel>
            {bucket.threads.map((thread) => {
              const area = areaByKey.get(thread.areaKey);
              return (
                <MapThreadRow
                  key={thread.key}
                  thread={thread}
                  colorClassName={area?.colorClassName ?? "text-muted-foreground"}
                  meta={threadRowMeta(thread, area?.title ?? null, gt)}
                  nowMs={nowMs}
                  highlighted={hoveredThreadKey === thread.key}
                  onHoverThread={onHoverThread}
                  onOpenThread={onOpenThread}
                />
              );
            })}
          </section>
        ))}
        {threads.length > shown.length ? (
          <div className="px-2.5 pt-2">
            <Button
              variant="ghost-muted"
              size="xs"
              onClick={() => setLimit(limit + RECENT_PAGE_SIZE)}
            >
              {gt`Show ${{ moreCount }} more`}
            </Button>
          </div>
        ) : null}
      </div>
    </>
  );
}

function AreaPanel({
  area,
  nowMs,
  matchedThreadKeys,
  hoveredThreadKey,
  orchestratorThreadId,
  onBack,
  onHoverThread,
  onOpenThread,
  onNewThread,
  onAsk,
}: {
  area: MapArea;
  nowMs: number;
  matchedThreadKeys: ReadonlySet<string> | null;
  hoveredThreadKey: string | null;
  orchestratorThreadId: string | null;
  onBack: () => void;
  onHoverThread: (threadKey: string | null) => void;
  onOpenThread: (thread: MapThread) => void;
  onNewThread: () => void;
  onAsk: (question: string) => void;
}) {
  const gt = useGT();
  const [question, setQuestion] = useState("");
  const [showAllSettled, setShowAllSettled] = useState(false);
  const summary = summarizeMapArea(area, nowMs);
  const matches = (thread: MapThread) =>
    matchedThreadKeys === null || matchedThreadKeys.has(thread.key);
  const orchestrator =
    area.threads.find((thread) => thread.shell.id === orchestratorThreadId) ?? null;
  const members = area.threads.filter((thread) => thread !== orchestrator && matches(thread));
  const needsYou = members.filter(
    (thread) => thread.attention === "needs" || thread.attention === "failed",
  );
  const open = members.filter((thread) => thread.open && !needsYou.includes(thread));
  const settled = members.filter((thread) => !thread.open && !needsYou.includes(thread));
  const shownSettled = showAllSettled ? settled : settled.slice(0, SETTLED_PREVIEW_SIZE);

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = question.trim();
    if (trimmed === "") return;
    onAsk(trimmed);
    setQuestion("");
  };

  const { movedThisWeek, idleTwoWeeks, mergedPullRequests, openPullRequests } = summary;
  const settledCount = settled.length;
  const facts = [
    movedThisWeek > 0 ? gt`${{ movedThisWeek }} moved this week` : null,
    idleTwoWeeks > 0 ? gt`${{ idleTwoWeeks }} idle two weeks or more` : null,
    mergedPullRequests > 0
      ? gt`${plural(
          { mergedPullRequests },
          {
            one: part`${{ mergedPullRequests }} PR merged`,
            other: part`${{ mergedPullRequests }} PRs merged`,
          },
        )}`
      : null,
    openPullRequests > 0
      ? gt`${plural(
          { openPullRequests },
          {
            one: part`${{ openPullRequests }} PR in review`,
            other: part`${{ openPullRequests }} PRs in review`,
          },
        )}`
      : null,
  ].filter((fact) => fact !== null);

  const rows = (threads: ReadonlyArray<MapThread>) =>
    threads.map((thread) => (
      <MapThreadRow
        key={thread.key}
        thread={thread}
        colorClassName={area.colorClassName}
        meta={threadRowMeta(thread, null, gt)}
        nowMs={nowMs}
        highlighted={hoveredThreadKey === thread.key}
        onHoverThread={onHoverThread}
        onOpenThread={onOpenThread}
      />
    ));

  return (
    <>
      <div className="flex h-11 shrink-0 items-center gap-2 border-b ps-1.5 pe-3">
        <Button
          variant="ghost-muted"
          size="icon-xs"
          aria-label={gt`Back to recent`}
          onClick={onBack}
        >
          <ArrowLeftIcon />
        </Button>
        <span
          aria-hidden="true"
          className={cn("size-2 shrink-0 rounded-full bg-current", area.colorClassName)}
        />
        <h2 className="min-w-0 flex-1 truncate font-medium text-sm">{area.title}</h2>
        <Button variant="outline" size="xs" onClick={onNewThread}>
          <PlusIcon />
          <T>New thread</T>
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-3">
        <div className="flex flex-col gap-2.5 px-2.5 pt-3">
          <p className="text-sm">
            <span className="font-medium">
              {gt`${{ open: summary.open }} open, ${{ settled: summary.settled }} settled.`}
            </span>{" "}
            <span className="text-muted-foreground">
              {facts.length > 0 ? facts.join(" · ") : gt`Nothing has moved here lately.`}
            </span>
          </p>
          {area.group === null ? (
            <p className="text-muted-foreground text-xs">
              <T>These threads are in no thread group, so no orchestrator answers for them.</T>
            </p>
          ) : (
            <div>
              <Button size="sm" onClick={() => onAsk(DEFAULT_ORCHESTRATOR_QUESTION)}>
                <BotIcon />
                <T>Ask where we stand</T>
              </Button>
            </div>
          )}
        </div>
        {orchestrator ? (
          <section>
            <PanelSectionLabel>{gt`Orchestrator`}</PanelSectionLabel>
            {rows([orchestrator])}
          </section>
        ) : null}
        {needsYou.length > 0 ? (
          <section>
            <PanelSectionLabel>{gt`Needs you`}</PanelSectionLabel>
            {rows(needsYou)}
          </section>
        ) : null}
        {open.length > 0 ? (
          <section>
            <PanelSectionLabel>
              {gt({ context: "heading above threads that are not settled" })`Open`}
            </PanelSectionLabel>
            {rows(open)}
          </section>
        ) : null}
        {settled.length > 0 ? (
          <section>
            <PanelSectionLabel>
              {gt({ context: "heading above threads that are settled" })`Settled`}
            </PanelSectionLabel>
            {rows(shownSettled)}
            {settled.length > shownSettled.length ? (
              <div className="px-2.5 pt-1">
                <Button variant="ghost-muted" size="xs" onClick={() => setShowAllSettled(true)}>
                  {gt`Show all ${{ settledCount }}`}
                </Button>
              </div>
            ) : null}
          </section>
        ) : null}
      </div>
      {area.group === null ? null : (
        <form className="flex shrink-0 items-center gap-1.5 border-t p-2.5" onSubmit={submit}>
          <Input
            aria-label={gt`Ask the orchestrator`}
            placeholder={gt`Ask the orchestrator about this area`}
            value={question}
            onChange={(event) => setQuestion(event.target.value)}
          />
          <Button
            type="submit"
            size="icon"
            aria-label={gt({ context: "verb, sends a question" })`Ask`}
            disabled={question.trim() === ""}
          >
            <ArrowUpIcon />
          </Button>
        </form>
      )}
    </>
  );
}
