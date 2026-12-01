import React, { useId } from "react";

interface BrandMarkProps {
  size?: number;
  framed?: boolean;
  monochrome?: boolean;
  className?: string;
}

/**
 * Provisional MonteCarlo geometric M + branching trajectory mark from the
 * Midnight Glass kit (replacing the rejected leaf icon). Marked explicitly as a
 * provisional candidate until a final brand asset is approved.
 */
export function BrandMark({
  size = 41,
  framed = true,
  monochrome = false,
  className = "",
}: BrandMarkProps) {
  const uid = useId().replace(/:/g, "");
  const gradId = `mc-provisional-grad-${uid}`;

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      aria-hidden="true"
      className={className}
    >
      {!monochrome && (
        <defs>
          <linearGradient id={gradId} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="#8af8ff" />
            <stop offset="100%" stopColor="#a98aff" />
          </linearGradient>
        </defs>
      )}
      {framed && (
        <rect
          x="2"
          y="2"
          width="60"
          height="60"
          rx="15"
          fill={monochrome ? "none" : "var(--mg-brand-tile-bg, #133359)"}
          stroke={monochrome ? "currentColor" : "var(--mg-brand-tile-stroke, #4876ab)"}
          strokeWidth={monochrome ? "2.4" : "1.5"}
        />
      )}
      <path
        d="M12 46 L22 17 L33 37 L44 17 L53 46 M33 37 L53 30"
        stroke={monochrome ? "currentColor" : `url(#${gradId})`}
        strokeWidth="4"
        strokeLinecap="round"
        strokeLinejoin="round"
        fill="none"
      />
      <circle cx="33" cy="37" r="2.3" fill={monochrome ? "currentColor" : "#ebfaff"} />
    </svg>
  );
}

export function BrandWordmark({
  compact = false,
  showTagline = true,
  className = "",
}: {
  compact?: boolean;
  showTagline?: boolean;
  className?: string;
}) {
  return (
    <div className={`inline-flex items-center gap-2.5 ${className}`}>
      <BrandMark size={compact ? 34 : 41} />
      <span className="workspace-brand-name">
        MonteCarlo
        {showTagline && <small>Personal ledger</small>}
      </span>
    </div>
  );
}
