import { part, plural, T, useGT } from "gt-react";
import { PlusIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import {
  layoutThreadMap,
  type MapArea,
  type MapLink,
  type MapPoint,
  type MapThread,
} from "./threadMap.logic";

interface ThreadMapCanvasProps {
  readonly areas: ReadonlyArray<MapArea>;
  readonly links: ReadonlyArray<MapLink>;
  readonly selectedAreaKey: string | null;
  readonly hoveredThreadKey: string | null;
  /** Null when no search is active; otherwise the threads that match it. */
  readonly matchedThreadKeys: ReadonlySet<string> | null;
  readonly describeThread: (thread: MapThread) => string;
  readonly onSelectArea: (areaKey: string | null) => void;
  readonly onHoverThread: (threadKey: string | null) => void;
  readonly onOpenThread: (thread: MapThread) => void;
  readonly onNewThread: (area: MapArea) => void;
}

const ATTENTION_RING_CLASS_NAME = {
  needs: "stroke-warning",
  failed: "stroke-destructive",
  working: "stroke-primary",
} as const;

function linkPath(from: MapPoint, to: MapPoint, width: number, height: number) {
  const middleX = (from.x + to.x) / 2;
  const middleY = (from.y + to.y) / 2;
  // Bow each tie toward the middle of the canvas so ties between neighbours do not overlap.
  const controlX = middleX + (width / 2 - middleX) * 0.22;
  const controlY = middleY + (height / 2 - middleY) * 0.22;
  return `M${from.x.toFixed(1)} ${from.y.toFixed(1)}Q${controlX.toFixed(1)} ${controlY.toFixed(1)} ${to.x.toFixed(1)} ${to.y.toFixed(1)}`;
}

export function ThreadMapCanvas({
  areas,
  links,
  selectedAreaKey,
  hoveredThreadKey,
  matchedThreadKeys,
  describeThread,
  onSelectArea,
  onHoverThread,
  onOpenThread,
  onNewThread,
}: ThreadMapCanvasProps) {
  const gt = useGT();
  const [element, setElement] = useState<HTMLDivElement | null>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [hoveredAreaKey, setHoveredAreaKey] = useState<string | null>(null);
  const hoverClearTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the layout is computed from the canvas's pixel size
  useEffect(() => {
    if (element === null) return;
    return observeResize(element, (entries) => {
      const rect = entries[entries.length - 1]?.contentRect;
      if (rect) setSize({ width: Math.round(rect.width), height: Math.round(rect.height) });
    });
  }, [element]);

  const layout = layoutThreadMap(areas, size.width, size.height);

  const enterArea = (areaKey: string) => {
    if (hoverClearTimer.current !== null) clearTimeout(hoverClearTimer.current);
    setHoveredAreaKey(areaKey);
  };
  // The label sits above the cluster with a gap between them; the delay keeps the
  // New thread button up while the pointer crosses it.
  const leaveArea = () => {
    if (hoverClearTimer.current !== null) clearTimeout(hoverClearTimer.current);
    hoverClearTimer.current = setTimeout(() => setHoveredAreaKey(null), 180);
  };

  let hovered: { thread: MapThread; point: MapPoint } | null = null;
  if (hoveredThreadKey !== null) {
    const point = layout.nodes.get(hoveredThreadKey);
    for (const area of areas) {
      const thread = area.threads.find((candidate) => candidate.key === hoveredThreadKey);
      if (thread && point) hovered = { thread, point };
    }
  }

  return (
    <div ref={setElement} className="relative min-w-0 flex-1 overflow-hidden bg-background">
      {layout.spacing > 0 ? (
        <svg
          width={layout.width}
          height={layout.height}
          className="absolute inset-0"
          role="img"
          aria-label={gt`Map of threads grouped by area`}
        >
          <g
            fill="none"
            className={cn(
              "stroke-border transition-opacity duration-200",
              selectedAreaKey !== null && "opacity-30",
            )}
          >
            {links.map((link) => {
              const from = layout.nodes.get(link.from);
              const to = layout.nodes.get(link.to);
              if (!from || !to) return null;
              const active = hoveredThreadKey === link.from || hoveredThreadKey === link.to;
              return (
                <path
                  key={link.key}
                  d={linkPath(from, to, layout.width, layout.height)}
                  className={active ? "stroke-muted-foreground" : undefined}
                />
              );
            })}
          </g>
          {areas.map((area) => {
            const point = layout.areas.get(area.key);
            if (!point) return null;
            const selected = selectedAreaKey === area.key;
            const areaHovered = hoveredAreaKey === area.key;
            return (
              <g
                key={area.key}
                className={cn("transition-opacity duration-200", area.colorClassName)}
                opacity={selectedAreaKey !== null && !selected ? 0.3 : 1}
                onPointerEnter={() => enterArea(area.key)}
                onPointerLeave={leaveArea}
              >
                <circle
                  cx={point.x}
                  cy={point.y}
                  r={point.r}
                  fill="currentColor"
                  fillOpacity={selected ? 0.1 : areaHovered ? 0.08 : 0.04}
                  stroke="currentColor"
                  strokeOpacity={selected ? 0.7 : areaHovered ? 0.45 : 0.18}
                  className="cursor-pointer"
                  onClick={() => onSelectArea(selected ? null : area.key)}
                />
                {area.threads.map((thread) => {
                  const node = layout.nodes.get(thread.key);
                  if (!node) return null;
                  const threadHovered = hoveredThreadKey === thread.key;
                  const matched = matchedThreadKeys === null || matchedThreadKeys.has(thread.key);
                  return (
                    <g key={thread.key} opacity={matched ? 1 : 0.1}>
                      {thread.attention ? (
                        <circle
                          cx={node.x}
                          cy={node.y}
                          r={node.r + 2.5}
                          fill="none"
                          strokeWidth={1.5}
                          className={ATTENTION_RING_CLASS_NAME[thread.attention]}
                        />
                      ) : null}
                      <circle
                        cx={node.x}
                        cy={node.y}
                        r={threadHovered ? node.r + 1 : node.r}
                        fill="currentColor"
                        fillOpacity={thread.open ? 1 : 0.42}
                        strokeWidth={threadHovered ? 1.5 : 1}
                        className={cn(
                          "cursor-pointer",
                          threadHovered ? "stroke-foreground" : "stroke-background",
                        )}
                        onPointerEnter={() => onHoverThread(thread.key)}
                        onPointerLeave={() => onHoverThread(null)}
                        onClick={() => onOpenThread(thread)}
                      />
                    </g>
                  );
                })}
                <circle
                  cx={point.x}
                  cy={point.y}
                  r={layout.spacing * 1.05}
                  stroke="currentColor"
                  strokeWidth={1.5}
                  pointerEvents="none"
                  className="fill-background"
                />
                <circle
                  cx={point.x}
                  cy={point.y}
                  r={layout.spacing * 0.38}
                  fill="currentColor"
                  pointerEvents="none"
                />
              </g>
            );
          })}
        </svg>
      ) : null}
      {areas.map((area) => {
        const point = layout.areas.get(area.key);
        if (!point) return null;
        const dimmed = selectedAreaKey !== null && selectedAreaKey !== area.key;
        const openCount = area.openCount;
        const threadCount = area.threads.length;
        const threadCountLabel = gt`${plural(
          { threadCount },
          { one: part`${{ threadCount }} thread`, other: part`${{ threadCount }} threads` },
        )}`;
        return (
          <div
            key={area.key}
            className={cn(
              "absolute flex -translate-x-1/2 -translate-y-full flex-col items-center transition-opacity duration-200",
              dimmed && "opacity-40",
            )}
            style={{ left: point.x, top: point.y - point.r - 4 }}
            onPointerEnter={() => enterArea(area.key)}
            onPointerLeave={leaveArea}
          >
            <button
              type="button"
              className="flex max-w-56 items-center gap-1.5 rounded-md px-1.5 py-0.5 text-sm font-medium text-foreground outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
              onClick={() => onSelectArea(selectedAreaKey === area.key ? null : area.key)}
            >
              <span
                aria-hidden="true"
                className={cn("size-2 shrink-0 rounded-full bg-current", area.colorClassName)}
              />
              <span className="truncate">{area.title}</span>
            </button>
            <div className="flex h-5 items-center">
              {hoveredAreaKey === area.key ? (
                <Button size="micro" variant="outline" onClick={() => onNewThread(area)}>
                  <PlusIcon />
                  <T>New thread</T>
                </Button>
              ) : (
                <span className="text-xs text-muted-foreground tabular-nums">
                  {openCount > 0 ? (
                    <span className="font-medium text-foreground">
                      {gt({
                        context: "count of threads that are not settled",
                      })`${{ openCount }} open`}
                    </span>
                  ) : null}
                  {openCount > 0 ? " · " : ""}
                  {threadCountLabel}
                </span>
              )}
            </div>
          </div>
        );
      })}
      {hovered ? (
        <div
          className="pointer-events-none absolute z-10 flex max-w-72 -translate-x-1/2 -translate-y-full flex-col rounded-md border bg-popover px-2 py-1 text-xs text-popover-foreground shadow-md"
          style={{
            left: Math.max(150, Math.min(layout.width - 150, hovered.point.x)),
            top: hovered.point.y - hovered.point.r - 8,
          }}
        >
          <span className="truncate font-medium">{hovered.thread.shell.title}</span>
          <span className="truncate text-muted-foreground">{describeThread(hovered.thread)}</span>
        </div>
      ) : null}
    </div>
  );
}
