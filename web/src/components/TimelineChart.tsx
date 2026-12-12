"use client";

import React, { useEffect, useId, useMemo, useRef, useState } from "react";
import { addDaysIso, daysBetween, formatDateLabel } from "@/lib/dates";
import { formatMoney } from "@/lib/money-format";

interface TimelineEvent {
  date: string;
  name: string;
  type: string;
  amount_cents: number;
  balance_after_cents: number;
}

type TimelinePoint = TimelineEvent;

interface TimelineChartProps {
  asOf: string;
  startingBalanceCents: number;
  events: TimelineEvent[];
  horizonDays: number;
  compact?: boolean;
}

type ChartRange = "full" | "30";

const DEFAULT_WIDTH = 690;
const PAD_TOP = 26;
const PAD_BOTTOM = 24;

function shortDate(iso: string): string {
  return formatDateLabel(iso).replace(/,\s*\d{4}$/, "");
}

function formatAxisDollar(cents: number, compact = false): string {
  const dollars = Math.round(cents / 100);
  const abs = Math.abs(dollars);
  const sign = dollars < 0 ? "-" : "";
  if (compact) {
    if (abs >= 1000) {
      const k = abs / 1000;
      return `${sign}$${Number.isInteger(k) ? k : k.toFixed(1)}k`;
    }
    return `${sign}$${abs}`;
  }
  return `${sign}$${abs.toLocaleString("en-US")}`;
}

function kindLabel(point: TimelinePoint): string {
  if (point.type === "starting") return "Starting point";
  if (point.type === "income") return "Income";
  if (point.type === "expense") return "Money out";
  return "Adjustment";
}

function niceAxisBounds(minCents: number, maxCents: number): { min: number; max: number; ticks: number[] } {
  const rawMin = Math.min(0, minCents);
  const rawMax = Math.max(100_00, maxCents);
  const span = Math.max(100_00, rawMax - rawMin);
  const approxStep = span / 5;
  const pow = Math.pow(10, Math.floor(Math.log10(approxStep)));
  const norm = approxStep / pow;
  const stepUnit = norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 2.5 ? 2.5 : norm <= 5 ? 5 : 10;
  const step = Math.max(10_000, Math.round(stepUnit * pow));
  const min = Math.floor(rawMin / step) * step;
  const max = Math.max(min + step, Math.ceil(rawMax / step) * step);
  const ticks: number[] = [];
  for (let val = min; val <= max + step * 0.01 && ticks.length < 8; val += step) {
    ticks.push(Math.round(val));
  }
  return { min, max, ticks };
}

export function TimelineChart({
  asOf,
  startingBalanceCents,
  events,
  horizonDays,
  compact = false,
}: TimelineChartProps) {
  const [active, setActive] = useState(0);
  const [range, setRange] = useState<ChartRange>("full");
  const [containerWidth, setContainerWidth] = useState(0);
  const sliderRef = useRef<HTMLDivElement>(null);
  const helpId = useId();
  const uid = useId().replace(/:/g, "");
  const areaGradId = `mc-tl-area-${uid}`;
  const glowFilterId = `mc-tl-glow-${uid}`;

  useEffect(() => {
    const el = sliderRef.current;
    if (!el) return;
    const measure = () => {
      const next = Math.round(el.getBoundingClientRect().width);
      if (next > 0) setContainerWidth(next);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width;
      if (w && w > 0) setContainerWidth(Math.round(w));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [events.length]);

  const allPoints = useMemo<TimelinePoint[]>(
    () => [
      {
        date: asOf,
        name: "Today",
        type: "starting",
        amount_cents: 0,
        balance_after_cents: startingBalanceCents,
      },
      ...events,
    ],
    [asOf, startingBalanceCents, events],
  );

  if (events.length === 0) {
    return (
      <p className="text-sm text-muted">
        Nothing is scheduled in the next {horizonDays} days, so this plan does not move the recorded balance.
      </p>
    );
  }

  const shortRangeDays = Math.min(30, horizonDays);
  const showRangeToggle = horizonDays > 30;
  const viewDays = showRangeToggle && range === "30" ? shortRangeDays : horizonDays;
  const viewEndExclusive = addDaysIso(asOf, viewDays);
  const points =
    showRangeToggle && range === "30"
      ? allPoints.filter((point, index) => index === 0 || point.date < viewEndExclusive)
      : allPoints;
  const effectiveActive = Math.min(active, points.length - 1);
  const selected = points[effectiveActive];

  const viewW = containerWidth > 0 ? Math.max(240, containerWidth) : DEFAULT_WIDTH;
  const isNarrow = viewW < 480;
  const padLeft = isNarrow ? 50 : 68;
  const padRight = isNarrow ? 12 : 16;
  const minRaw = Math.min(0, ...points.map((point) => point.balance_after_cents));
  const maxRaw = Math.max(...points.map((point) => point.balance_after_cents));
  const HEIGHT = compact ? (isNarrow ? 148 : 138) : (isNarrow ? 204 : 196);
  const axis = niceAxisBounds(minRaw, maxRaw);
  const balanceRange = axis.max - axis.min || 1;
  const chartW = Math.max(120, viewW - padLeft - padRight);
  const chartH = HEIGHT - PAD_TOP - PAD_BOTTOM;
  const baselineY = PAD_TOP + chartH;

  const xAt = (iso: string) => {
    const offset = Math.max(0, Math.min(viewDays, daysBetween(asOf, iso)));
    return padLeft + (offset / Math.max(1, viewDays)) * chartW;
  };
  const yAt = (balance: number) => PAD_TOP + chartH - ((balance - axis.min) / balanceRange) * chartH;

  // Step trajectory: holds balance constant between dated events, stepping on each date.
  const stepPath = points
    .map((point, index) => {
      const x = xAt(point.date);
      if (index === 0) return `M ${x} ${yAt(point.balance_after_cents)}`;
      const previous = points[index - 1];
      return `L ${x} ${yAt(previous.balance_after_cents)} L ${x} ${yAt(point.balance_after_cents)}`;
    })
    .join(" ")
    .concat(` L ${padLeft + chartW} ${yAt(points[points.length - 1].balance_after_cents)}`);

  const areaPath = `${stepPath} L ${padLeft + chartW} ${baselineY} L ${padLeft} ${baselineY} Z`;

  const zeroY = yAt(0);
  const zeroVisible = zeroY >= PAD_TOP && zeroY <= baselineY && axis.min < 0;
  const activeX = xAt(selected.date);
  const activeY = yAt(selected.balance_after_cents);
  const endY = yAt(points[points.length - 1].balance_after_cents);
  const endX = padLeft + chartW;

  // Keep only vertically separated Y labels and draw one formatted label per tick.
  const visibleYTickSet = new Set<number>();
  let lastLabeledY = Number.POSITIVE_INFINITY;
  const minYGap = isNarrow ? 22 : 18;
  for (const val of axis.ticks) {
    const y = yAt(val);
    if (Math.abs(lastLabeledY - y) >= minYGap) {
      visibleYTickSet.add(val);
      lastLabeledY = y;
    }
  }

  // Pick a notable highlight callout (e.g., lowest outflow event) when Today is selected
  let highlightIndex = -1;
  if (points.length > 1) {
    let minOutflow = 0;
    points.forEach((pt, idx) => {
      if (idx > 0 && pt.amount_cents < minOutflow) {
        minOutflow = pt.amount_cents;
        highlightIndex = idx;
      }
    });
  }
  const calloutIndex = effectiveActive > 0 ? effectiveActive : highlightIndex;
  const calloutPoint = calloutIndex > 0 ? points[calloutIndex] : null;
  const calloutX = calloutPoint ? xAt(calloutPoint.date) : 0;
  const calloutY = calloutPoint ? yAt(calloutPoint.balance_after_cents) : 0;
  const showHighlightCallout =
    calloutPoint !== null && Math.abs(calloutX - padLeft) > 95 && Math.abs(endX - calloutX) > 45;
  const calloutAmountText = calloutPoint ? formatMoney(calloutPoint.amount_cents) : "";
  const calloutTitle = calloutPoint ? `${calloutAmountText} ${calloutPoint.name.slice(0, 10)}` : "";
  const calloutW = Math.max(116, Math.round(calloutTitle.length * 6.5 + 18));
  const calloutBoxX = Math.min(endX - calloutW, Math.max(padLeft + 28, calloutX - calloutW / 2));
  const calloutCenterX = calloutBoxX + calloutW / 2;

  // Distinct, collision-free date ticks along bottom axis (handles 1-day and narrow charts cleanly).
  const targetTickCount = isNarrow ? 4 : 6;
  const distinctDayCount = Math.max(1, viewDays);
  const candidateTickCount = Math.min(targetTickCount, distinctDayCount);
  const rawDateTicks: { iso: string; dayOffset: number; label: string; x: number }[] = [];
  const seenOffsets = new Set<number>();
  for (let i = 0; i < candidateTickCount; i += 1) {
    const dayOffset =
      candidateTickCount === 1
        ? 0
        : Math.round(((viewDays - 1) * i) / (candidateTickCount - 1));
    if (seenOffsets.has(dayOffset)) continue;
    seenOffsets.add(dayOffset);
    const iso = addDaysIso(asOf, dayOffset);
    rawDateTicks.push({
      iso,
      dayOffset,
      label: shortDate(iso),
      x: padLeft + (dayOffset / Math.max(1, viewDays)) * chartW,
    });
  }
  const minDateGapPx = 54;
  const dateTicks = rawDateTicks.filter((tick, idx) => {
    if (idx === 0 || idx === rawDateTicks.length - 1) return true;
    const prev = rawDateTicks[idx - 1];
    const last = rawDateTicks[rawDateTicks.length - 1];
    return tick.x - prev.x >= minDateGapPx && last.x - tick.x >= minDateGapPx;
  });

  const selectedDescription = `${selected.name} on ${formatDateLabel(selected.date)}${
    selected.type === "starting" ? "" : `, ${kindLabel(selected).toLowerCase()}`
  }. Planned balance ${formatMoney(selected.balance_after_cents)}.`;
  const summary = `Exact schedule: planned balance starts at ${formatMoney(
    startingBalanceCents,
  )} and ends at ${formatMoney(points[points.length - 1].balance_after_cents)}.`;

  function selectFromPointer(event: React.PointerEvent<SVGSVGElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    const svgX = ((event.clientX - rect.left) / rect.width) * viewW;
    let nearest = 0;
    let nearestDistance = Number.POSITIVE_INFINITY;
    points.forEach((point, index) => {
      const distance = Math.abs(xAt(point.date) - svgX);
      if (distance < nearestDistance) {
        nearest = index;
        nearestDistance = distance;
      }
    });
    setActive(nearest);
  }

  function handleKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    const last = points.length - 1;
    let next = effectiveActive;
    switch (event.key) {
      case "ArrowRight":
      case "ArrowDown":
        next = Math.min(last, effectiveActive + 1);
        break;
      case "ArrowLeft":
      case "ArrowUp":
        next = Math.max(0, effectiveActive - 1);
        break;
      case "Home":
        next = 0;
        break;
      case "End":
        next = last;
        break;
      case "PageDown":
        next = Math.min(last, effectiveActive + 5);
        break;
      case "PageUp":
        next = Math.max(0, effectiveActive - 5);
        break;
      default:
        return;
    }
    event.preventDefault();
    setActive(next);
  }

  function changeRange(next: ChartRange) {
    setRange(next);
    setActive(0);
  }

  return (
    <div className={compact ? "space-y-2.5" : "space-y-3"}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p id={helpId} className={compact ? "text-xs text-muted" : "max-w-2xl text-sm text-muted"}>
          {compact
            ? "Exact schedule by dated event. Select or use arrow keys to inspect a point."
            : "This line is the exact schedule, not the range of modeled futures. It steps on each dated event. Use the arrow keys on the chart, or tap a point, to inspect one event."}
        </p>
        {showRangeToggle && (
          <div role="group" aria-label="Chart date range" className="flex flex-wrap gap-1.5">
            <button
              type="button"
              aria-pressed={range === "30"}
              onClick={() => changeRange("30")}
              className={`min-h-9 rounded-control border px-2.5 text-xs font-semibold transition ${
                range === "30" ? "border-accent bg-accent-soft text-ink" : "border-line bg-inset text-muted hover:text-ink"
              }`}
            >
              First 30 days
            </button>
            <button
              type="button"
              aria-pressed={range === "full"}
              onClick={() => changeRange("full")}
              className={`min-h-9 rounded-control border px-2.5 text-xs font-semibold transition ${
                range === "full" ? "border-accent bg-accent-soft text-ink" : "border-line bg-inset text-muted hover:text-ink"
              }`}
            >
              Full {horizonDays}-day plan
            </button>
          </div>
        )}
      </div>

      <div
        ref={sliderRef}
        role="slider"
        tabIndex={0}
        aria-label="Inspect the exact schedule by scheduled event"
        aria-valuemin={0}
        aria-valuemax={points.length - 1}
        aria-valuenow={effectiveActive}
        aria-valuetext={selectedDescription}
        aria-describedby={helpId}
        onKeyDown={handleKeyDown}
        className="rounded-control"
      >
        <svg
          viewBox={`0 0 ${viewW} ${HEIGHT}`}
          aria-hidden="true"
          className="h-auto w-full select-none"
          onPointerDown={selectFromPointer}
          onPointerMove={(event) => {
            if (event.buttons === 1) selectFromPointer(event);
          }}
          style={{ touchAction: "pan-y" }}
        >
          <title>{summary}</title>
          <defs>
            <linearGradient id={areaGradId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="var(--mg-chart-area-top)" />
              <stop offset="100%" stopColor="var(--mg-chart-area-bot)" />
            </linearGradient>
            <filter id={glowFilterId} x="-10%" y="-20%" width="120%" height="140%">
              <feGaussianBlur stdDeviation="2.6" />
            </filter>
          </defs>

          {/* Horizontal gridlines + Y labels (strictly 1 label per separated tick) */}
          {axis.ticks.map((tickVal) => {
            const y = yAt(tickVal);
            return (
              <g key={tickVal}>
                <line
                  x1={padLeft}
                  y1={y}
                  x2={endX}
                  y2={y}
                  stroke="var(--mg-chart-grid)"
                  strokeWidth="0.8"
                />
                {visibleYTickSet.has(tickVal) && (
                  <text
                    x={padLeft - 8}
                    y={y + 4}
                    textAnchor="end"
                    fill="var(--mg-chart-label)"
                    fontSize="11.5"
                  >
                    {formatAxisDollar(tickVal, isNarrow)}
                  </text>
                )}
              </g>
            );
          })}

          {zeroVisible && (
            <>
              <line
                x1={padLeft}
                y1={zeroY}
                x2={endX}
                y2={zeroY}
                stroke="var(--danger)"
                strokeDasharray="5 4"
                strokeWidth="1"
              />
              <text x={endX - 6} y={zeroY - 5} textAnchor="end" fill="var(--danger)" fontSize="11">
                Zero
              </text>
            </>
          )}

          {/* Area under step curve */}
          <path d={areaPath} fill={`url(#${areaGradId})`} />

          {/* Glowing cyan line + crisp stroke */}
          <path
            d={stepPath}
            fill="none"
            stroke="var(--mg-chart-glow)"
            strokeWidth="4"
            strokeOpacity="0.45"
            filter={`url(#${glowFilterId})`}
          />
          <path d={stepPath} fill="none" stroke="var(--mg-chart-line)" strokeWidth="2.1" />

          {/* Today marker stem + pill */}
          <line
            x1={padLeft}
            y1={22}
            x2={padLeft}
            y2={baselineY}
            stroke="var(--mg-violet)"
            strokeOpacity="0.65"
            strokeWidth="1"
            strokeDasharray="3 3"
          />
          {!isNarrow && (
            <g>
              <rect
                x={padLeft - 18}
                y={1}
                width="48"
                height="19"
                rx="6"
                fill="var(--mg-chart-callout-bg)"
                stroke="var(--mg-chart-callout-stroke)"
              />
              <text x={padLeft + 6} y={14} textAnchor="middle" fill="var(--mg-chart-callout-ink)" fontSize="11" fontWeight="600">
                Today
              </text>
            </g>
          )}

          {/* Highlight / inspected event callout pill */}
          {showHighlightCallout && calloutPoint && (
            <g>
              <line
                x1={calloutX}
                y1={Math.max(26, calloutY - 26)}
                x2={calloutX}
                y2={calloutY}
                stroke="var(--mg-violet)"
                strokeOpacity="0.7"
                strokeWidth="1"
                strokeDasharray="3 3"
              />
              {!isNarrow && (
                <g>
                  <rect
                    x={calloutBoxX}
                    y={Math.max(4, calloutY - 62)}
                    width={calloutW}
                    height="36"
                    rx="7"
                    fill="var(--mg-chart-callout-bg)"
                    stroke="var(--mg-chart-callout-stroke)"
                  />
                  <text
                    x={calloutCenterX}
                    y={Math.max(19, calloutY - 47)}
                    textAnchor="middle"
                    fill="var(--mg-chart-callout-ink)"
                    fontSize="11"
                    fontWeight="600"
                  >
                    {calloutTitle}
                  </text>
                  <text
                    x={calloutCenterX}
                    y={Math.max(33, calloutY - 33)}
                    textAnchor="middle"
                    fill="var(--mg-chart-callout-ink)"
                    fontSize="10.5"
                  >
                    {shortDate(calloutPoint.date)}
                  </text>
                </g>
              )}
              <circle cx={calloutX} cy={calloutY} r="4.2" fill="var(--mg-violet)" stroke="#eddaff" strokeWidth="1.2" />
            </g>
          )}

          {/* Active vertical cursor line when inspecting */}
          {effectiveActive > 0 && (
            <line
              x1={activeX}
              y1={PAD_TOP}
              x2={activeX}
              y2={baselineY}
              stroke="var(--mg-violet)"
              strokeOpacity="0.45"
              strokeWidth="1"
            />
          )}

          {/* Event points for pointer selection */}
          {points.map((point, index) => {
            const cx = xAt(point.date);
            const cy = yAt(point.balance_after_cents);
            const isActive = index === effectiveActive;
            const dotFill =
              index === 0
                ? "var(--mg-violet)"
                : point.amount_cents < 0
                  ? "var(--danger)"
                  : "var(--mg-chart-line)";
            return (
              <circle
                key={`${point.date}-${index}`}
                cx={cx}
                cy={cy}
                r={isActive ? 5 : 3.2}
                fill={dotFill}
                stroke={isActive ? "var(--ink)" : "#eddaff"}
                strokeWidth={isActive ? 1.8 : 0.9}
                strokeOpacity={isActive ? 1 : 0.75}
                onPointerDown={(event) => {
                  event.stopPropagation();
                  setActive(index);
                }}
                onPointerEnter={() => setActive(index)}
                style={{ cursor: "pointer" }}
              />
            );
          })}

          {/* Bright cyan endpoint dot */}
          <circle cx={endX} cy={endY} r="4.4" fill="var(--mg-chart-glow)" />

          {/* Bottom date ticks */}
          {dateTicks.map((tick, idx) => {
            const isFirst = idx === 0;
            const isLast = idx === dateTicks.length - 1;
            const anchor = dateTicks.length === 1 || isFirst ? "start" : isLast ? "end" : "middle";
            const x = isLast && !isFirst ? Math.min(tick.x, viewW - padRight) : tick.x;
            return (
              <text
                key={tick.iso}
                x={x}
                y={HEIGHT - 6}
                textAnchor={anchor}
                fill="var(--mg-chart-label)"
                fontSize="11.5"
              >
                {tick.label}
              </text>
            );
          })}
        </svg>
      </div>

      <p className="text-xs text-muted" aria-live="polite">
        <strong className="text-ink">{selected.name}</strong> · {formatDateLabel(selected.date)}
        {selected.type === "starting" ? "" : ` (${kindLabel(selected).toLowerCase()})`}
        {selected.amount_cents !== 0 && (
          <>
            {" "}
            · {selected.amount_cents > 0 ? "in" : "out"} {formatMoney(Math.abs(selected.amount_cents))}
          </>
        )}
        {" · "}
        Planned balance <strong className="tabular-nums text-ink">{formatMoney(selected.balance_after_cents)}</strong>
      </p>

      {!compact && (
        <>
          <ul aria-label="Planned balance after each scheduled event in this chart view" className="space-y-2 md:hidden">
            {points.map((point, index) => (
              <li
                key={`${point.date}-${point.name}-card-${index}`}
                className="rounded-control border border-line bg-inset px-3 py-2 text-sm"
              >
                <p className="font-medium text-ink">{point.name}</p>
                <p className="text-muted">
                  {formatDateLabel(point.date)} · {kindLabel(point)}
                </p>
                <p className="tabular-nums text-ink">
                  {point.amount_cents === 0 ? "No amount" : formatMoney(point.amount_cents)} · balance after{" "}
                  {formatMoney(point.balance_after_cents)}
                </p>
              </li>
            ))}
          </ul>

          <div className="hidden max-w-full overflow-x-auto md:block">
            <table className="w-full min-w-[32rem] border-collapse text-left text-sm">
              <caption className="mb-2 text-left text-sm text-muted">
                Planned balance after each scheduled event in this chart view. The same numbers are in the chart.
              </caption>
              <thead>
                <tr className="border-b border-line text-muted">
                  <th scope="col" className="py-2 pr-3 font-medium">
                    Date
                  </th>
                  <th scope="col" className="py-2 pr-3 font-medium">
                    What
                  </th>
                  <th scope="col" className="py-2 pr-3 font-medium">
                    Kind
                  </th>
                  <th scope="col" className="py-2 pr-3 text-right font-medium">
                    Amount
                  </th>
                  <th scope="col" className="py-2 text-right font-medium">
                    Balance after
                  </th>
                </tr>
              </thead>
              <tbody>
                {points.map((point, index) => (
                  <tr key={`${point.date}-${point.name}-${index}`} className="border-b border-line">
                    <td className="py-2 pr-3 tabular-nums">{formatDateLabel(point.date)}</td>
                    <td className="py-2 pr-3">{point.name}</td>
                    <td className="py-2 pr-3">{kindLabel(point)}</td>
                    <td className="py-2 pr-3 text-right tabular-nums">
                      {point.amount_cents === 0 ? "—" : formatMoney(point.amount_cents)}
                    </td>
                    <td className="py-2 text-right tabular-nums">{formatMoney(point.balance_after_cents)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}
