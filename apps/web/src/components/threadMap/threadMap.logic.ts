import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";

import { PROJECT_ICON_COLORS } from "~/projectIconColors";
import { resolveSidebarThreadStatus } from "../Sidebar.logic";

/** Threads no collection has claimed yet share one neutral cluster. */
const UNSORTED_AREA_KEY = "unsorted";

const AREA_COLOR_ORDER = [
  "blue",
  "emerald",
  "amber",
  "violet",
  "rose",
  "lime",
  "orange",
  "cyan",
  "fuchsia",
  "teal",
  "indigo",
  "yellow",
  "pink",
  "sky",
  "green",
  "red",
  "purple",
] as const;

const UNSORTED_COLOR_CLASS_NAME = "text-muted-foreground";

export type MapAttention = "needs" | "failed" | "working" | null;

export interface MapThread {
  readonly key: string;
  readonly shell: EnvironmentThreadShell;
  readonly areaKey: string;
  readonly open: boolean;
  readonly attention: MapAttention;
  readonly subagents: number;
}

export interface MapArea {
  /** `${environmentId}:${collectionId}`, the same key the sidebar uses for a collection. */
  readonly key: string;
  readonly collection: { readonly id: string; readonly title: string } | null;
  readonly title: string;
  readonly colorClassName: string;
  readonly threads: ReadonlyArray<MapThread>;
  readonly openCount: number;
  readonly attentionCount: number;
}

function mapThreadKey(thread: Pick<EnvironmentThreadShell, "environmentId" | "id">) {
  return `${thread.environmentId}:${thread.id}`;
}

function resolveAttention(thread: EnvironmentThreadShell): MapAttention {
  const status = resolveSidebarThreadStatus(thread);
  if (status === "approval" || status === "input" || status === "request") return "needs";
  if (status === "failed" || status === "limited") return "failed";
  if (status === "working") return "working";
  return null;
}

const ATTENTION_RANK: Record<NonNullable<MapAttention>, number> = {
  needs: 3,
  failed: 2,
  working: 1,
};

function compareMapThreads(left: MapThread, right: MapThread) {
  const attention =
    (right.attention ? ATTENTION_RANK[right.attention] : 0) -
    (left.attention ? ATTENTION_RANK[left.attention] : 0);
  if (attention !== 0) return attention;
  if (left.open !== right.open) return left.open ? -1 : 1;
  return right.shell.updatedAt.localeCompare(left.shell.updatedAt);
}

/**
 * Groups the visible threads into areas, one per collection, and counts the
 * subagent threads under each from the full shell list.
 */
export function buildMapAreas(
  visibleThreads: ReadonlyArray<EnvironmentThreadShell>,
  allThreads: ReadonlyArray<EnvironmentThreadShell>,
  /** Name of the area for threads in no collection, in the language on screen. */
  unsortedTitle: string,
): MapArea[] {
  const subagentCounts = new Map<string, number>();
  for (const thread of allThreads) {
    if (thread.lineage.relationshipToParent !== "subagent") continue;
    const rootId = thread.lineage.rootThreadId ?? thread.lineage.parentThreadId;
    if (rootId === null) continue;
    const key = `${thread.environmentId}:${rootId}`;
    subagentCounts.set(key, (subagentCounts.get(key) ?? 0) + 1);
  }

  const groups = new Map<
    string,
    { collection: MapArea["collection"]; latestAt: string; threads: MapThread[] }
  >();
  for (const shell of visibleThreads) {
    const collection = shell.collection ?? null;
    const areaKey =
      collection === null ? UNSORTED_AREA_KEY : `${shell.environmentId}:${collection.id}`;
    const key = mapThreadKey(shell);
    const thread: MapThread = {
      key,
      shell,
      areaKey,
      open: shell.settledOverride !== "settled",
      attention: resolveAttention(shell),
      subagents: subagentCounts.get(key) ?? 0,
    };
    const group = groups.get(areaKey);
    if (!group) {
      groups.set(areaKey, { collection, latestAt: shell.updatedAt, threads: [thread] });
      continue;
    }
    group.threads.push(thread);
    // A rename reaches members one at a time, so the newest member's title wins.
    if (collection !== null && shell.updatedAt > group.latestAt) {
      group.collection = collection;
      group.latestAt = shell.updatedAt;
    }
  }

  const sorted = [...groups.entries()].toSorted(([leftKey, left], [rightKey, right]) => {
    if (leftKey === UNSORTED_AREA_KEY) return 1;
    if (rightKey === UNSORTED_AREA_KEY) return -1;
    return (
      (left.collection?.title ?? "").localeCompare(right.collection?.title ?? "") ||
      leftKey.localeCompare(rightKey)
    );
  });

  return sorted.map(([key, group], index) => {
    const colorValue = AREA_COLOR_ORDER[index % AREA_COLOR_ORDER.length];
    const colorClassName =
      key === UNSORTED_AREA_KEY
        ? UNSORTED_COLOR_CLASS_NAME
        : (PROJECT_ICON_COLORS.find((color) => color.value === colorValue)?.className ??
          UNSORTED_COLOR_CLASS_NAME);
    const threads = group.threads.toSorted(compareMapThreads);
    return {
      key,
      collection: group.collection,
      title: group.collection?.title ?? unsortedTitle,
      colorClassName,
      threads,
      openCount: threads.filter((thread) => thread.open).length,
      attentionCount: threads.filter(
        (thread) => thread.attention === "needs" || thread.attention === "failed",
      ).length,
    };
  });
}

export interface MapPoint {
  readonly x: number;
  readonly y: number;
  readonly r: number;
}

export interface ThreadMapLayout {
  readonly width: number;
  readonly height: number;
  readonly spacing: number;
  readonly areas: ReadonlyMap<string, MapPoint>;
  readonly nodes: ReadonlyMap<string, MapPoint>;
}

const GOLDEN_ANGLE = 2.399963229728653;
/** Slots left empty at the middle of a cluster, where the area's hub sits. */
const HUB_SLOTS = 3;
const LABEL_SPACE = 46;

/**
 * Lays areas out on a grid sized to the canvas and packs each area's threads
 * in a sunflower spiral, most urgent and most recent nearest the middle.
 */
export function layoutThreadMap(
  areas: ReadonlyArray<MapArea>,
  width: number,
  height: number,
): ThreadMapLayout {
  const areaPoints = new Map<string, MapPoint>();
  const nodes = new Map<string, MapPoint>();
  if (areas.length === 0 || width <= 0 || height <= 0) {
    return { width, height, spacing: 0, areas: areaPoints, nodes };
  }
  const count = areas.length;
  const columns = Math.max(1, Math.min(count, Math.round(Math.sqrt((count * width) / height))));
  const rows = Math.ceil(count / columns);
  const cellWidth = width / columns;
  const cellHeight = height / rows;
  const fit = Math.min(cellWidth - 28, cellHeight - LABEL_SPACE - 18) / 2;
  const spacingFor = (threadCount: number) =>
    Math.max(3, Math.min(9, fit / (Math.sqrt(threadCount + HUB_SLOTS) + 1.4)));
  // Collections share one density so a bigger cluster means more threads. The unsorted
  // pile is often far larger, so it packs to its own cell instead of shrinking the rest.
  const sortedSizes = areas
    .filter((area) => area.key !== UNSORTED_AREA_KEY)
    .map((area) => area.threads.length);
  const spacing = spacingFor(Math.max(1, ...sortedSizes));

  areas.forEach((area, index) => {
    const row = Math.floor(index / columns);
    const column = index % columns;
    const inRow = row === rows - 1 ? count - columns * (rows - 1) : columns;
    const centerX = ((columns - inRow) * cellWidth) / 2 + cellWidth * (column + 0.5);
    const centerY = cellHeight * row + LABEL_SPACE + (cellHeight - LABEL_SPACE) / 2 - 4;
    const areaSpacing =
      area.key === UNSORTED_AREA_KEY ? Math.min(spacing, spacingFor(area.threads.length)) : spacing;
    areaPoints.set(area.key, {
      x: centerX,
      y: centerY,
      r: areaSpacing * (Math.sqrt(area.threads.length + HUB_SLOTS) + 1.3),
    });
    area.threads.forEach((thread, slot) => {
      const distance = areaSpacing * Math.sqrt(slot + HUB_SLOTS);
      const angle = slot * GOLDEN_ANGLE + index;
      nodes.set(thread.key, {
        x: centerX + distance * Math.cos(angle),
        y: centerY + distance * Math.sin(angle),
        r:
          ((thread.open ? 0.7 : 0.5) + Math.min(0.55, Math.sqrt(thread.subagents) * 0.07)) *
          areaSpacing,
      });
    });
  });
  return { width, height, spacing, areas: areaPoints, nodes };
}

export interface MapLink {
  readonly key: string;
  readonly from: string;
  readonly to: string;
}

const MAX_LINKS = 240;

/** Two threads are tied together when they carry the same pull request. */
export function buildMapLinks(areas: ReadonlyArray<MapArea>): MapLink[] {
  const byPullRequest = new Map<string, string[]>();
  for (const area of areas) {
    for (const thread of area.threads) {
      for (const pullRequest of thread.shell.pullRequests) {
        const holders = byPullRequest.get(pullRequest.url);
        if (holders) holders.push(thread.key);
        else byPullRequest.set(pullRequest.url, [thread.key]);
      }
    }
  }
  const links = new Map<string, MapLink>();
  for (const holders of byPullRequest.values()) {
    for (let left = 0; left < holders.length; left += 1) {
      for (let right = left + 1; right < holders.length; right += 1) {
        const from = holders[left];
        const to = holders[right];
        if (from === undefined || to === undefined || from === to) continue;
        const key = from < to ? `${from}|${to}` : `${to}|${from}`;
        if (!links.has(key)) links.set(key, { key, from, to });
        if (links.size >= MAX_LINKS) return [...links.values()];
      }
    }
  }
  return [...links.values()];
}

/** Matches a thread by its title, its area, or any pull request it carries. */
export function mapThreadMatchesQuery(thread: MapThread, areaTitle: string, query: string) {
  if (query === "") return true;
  if (thread.shell.title.toLowerCase().includes(query)) return true;
  if (areaTitle.toLowerCase().includes(query)) return true;
  return thread.shell.pullRequests.some(
    (pullRequest) =>
      `${pullRequest.repository}#${pullRequest.number}`.toLowerCase().includes(query) ||
      (pullRequest.snapshot?.title.toLowerCase().includes(query) ?? false),
  );
}

const DAY_MS = 86_400_000;

export interface MapAreaSummary {
  readonly open: number;
  readonly settled: number;
  readonly movedThisWeek: number;
  readonly idleTwoWeeks: number;
  readonly mergedPullRequests: number;
  readonly openPullRequests: number;
}

export function summarizeMapArea(area: MapArea, nowMs: number): MapAreaSummary {
  const pullRequestStates = new Map<string, string>();
  let movedThisWeek = 0;
  let idleTwoWeeks = 0;
  for (const thread of area.threads) {
    for (const pullRequest of thread.shell.pullRequests) {
      if (pullRequest.snapshot) pullRequestStates.set(pullRequest.url, pullRequest.snapshot.state);
    }
    if (!thread.open) continue;
    const idleMs = nowMs - Date.parse(thread.shell.updatedAt);
    if (idleMs <= 7 * DAY_MS) movedThisWeek += 1;
    if (idleMs >= 14 * DAY_MS) idleTwoWeeks += 1;
  }
  const states = [...pullRequestStates.values()];
  return {
    open: area.openCount,
    settled: area.threads.length - area.openCount,
    movedThisWeek,
    idleTwoWeeks,
    mergedPullRequests: states.filter((state) => state === "merged").length,
    openPullRequests: states.filter((state) => state === "open").length,
  };
}

export type RecentBucket = "today" | "yesterday" | "week" | "month" | "older";

export function resolveRecentBucket(updatedAt: string, nowMs: number): RecentBucket {
  const startOfToday = new Date(nowMs);
  startOfToday.setHours(0, 0, 0, 0);
  const updatedMs = Date.parse(updatedAt);
  if (updatedMs >= startOfToday.getTime()) return "today";
  if (updatedMs >= startOfToday.getTime() - DAY_MS) return "yesterday";
  if (updatedMs >= startOfToday.getTime() - 6 * DAY_MS) return "week";
  if (updatedMs >= startOfToday.getTime() - 29 * DAY_MS) return "month";
  return "older";
}

/** The first message of an area's orchestrator thread: where to look, then the question. */
export function buildOrchestratorPrompt(area: MapArea, question: string) {
  if (area.collection === null) return question;
  return [
    `You are the orchestrator for the "${area.title}" area. Its ${area.threads.length} threads are in the T3 collection "${area.collection.title}" (id ${area.collection.id}).`,
    "List them with t3_thread_list using that collectionId, read the ones that matter with t3_thread_read, and answer from what they say. When a thread should continue, send it a message with t3_thread_send instead of redoing its work here.",
    "",
    question,
  ].join("\n");
}

export const DEFAULT_ORCHESTRATOR_QUESTION =
  "Where do we stand, and what needs to happen next? Lead with anything waiting on me.";
