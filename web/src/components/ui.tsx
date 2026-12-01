import React from "react";
import { AlertCircle, AlertTriangle, CheckCircle2, Info } from "lucide-react";

export const fieldClass =
  "workspace-field w-full min-h-11 rounded-control border px-3 text-base text-ink placeholder:text-muted/75";

export type SurfaceTier = "signature" | "standard" | "violet" | "quiet" | "inset";

const tierClass: Record<SurfaceTier, string> = {
  signature: "mg-glass-signature p-5 sm:p-6",
  standard: "mg-glass p-4 sm:p-6",
  violet: "mg-glass-violet p-4 sm:p-6",
  quiet: "mg-glass-quiet",
  inset: "rounded-panel border border-line bg-inset p-4",
};

export function GlassSurface({
  tier = "quiet",
  className = "",
  children,
  ...props
}: React.ComponentPropsWithRef<"section"> & { tier?: SurfaceTier }) {
  return (
    <section {...props} className={`${tierClass[tier]} ${className}`}>
      {children}
    </section>
  );
}

type Tone = "info" | "warning" | "danger" | "ok";

const toneClass: Record<Tone, string> = {
  info: "border-line bg-inset text-ink",
  warning: "border-warning bg-warning-soft text-ink",
  danger: "border-danger bg-danger-soft text-ink",
  ok: "border-positive bg-positive-soft text-ink",
};

const toneIcon: Record<
  Tone,
  React.ComponentType<{ size?: number; className?: string; "aria-hidden"?: boolean }>
> = {
  info: Info,
  warning: AlertTriangle,
  danger: AlertCircle,
  ok: CheckCircle2,
};

const toneIconColor: Record<Tone, string> = {
  info: "text-accent",
  warning: "text-warning",
  danger: "text-danger",
  ok: "text-positive",
};

export function StatusChip({
  tone = "info",
  children,
  className = "",
}: {
  tone?: Tone | "accent";
  children: React.ReactNode;
  className?: string;
}) {
  const chipStyle =
    tone === "accent"
      ? "border-accent/40 bg-accent-soft text-ink"
      : toneClass[tone];
  const Icon = tone === "accent" ? Info : toneIcon[tone];
  const iconColor = tone === "accent" ? "text-accent" : toneIconColor[tone];
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-semibold ${chipStyle} ${className}`}
    >
      <Icon size={13} className={iconColor} aria-hidden={true} />
      <span>{children}</span>
    </span>
  );
}

export function Notice({
  tone = "info",
  title,
  children,
}: {
  tone?: Tone;
  title?: string;
  children: React.ReactNode;
}) {
  const Icon = toneIcon[tone];
  return (
    <div className={`rounded-panel border px-4 py-3 text-sm ${toneClass[tone]}`}>
      <div className="flex items-start gap-2.5">
        <Icon size={17} className={`mt-0.5 shrink-0 ${toneIconColor[tone]}`} aria-hidden={true} />
        <div className="min-w-0 flex-1">
          {title && <p className="font-semibold">{title}</p>}
          <div className={title ? "mt-1" : undefined}>{children}</div>
        </div>
      </div>
    </div>
  );
}

export function Panel({
  title,
  lede,
  tier = "quiet",
  children,
  id,
}: {
  title: string;
  lede?: string;
  tier?: SurfaceTier;
  children: React.ReactNode;
  id?: string;
}) {
  return (
    <section id={id} className={tierClass[tier]}>
      <h2 className="text-lg font-semibold tracking-tight text-ink">{title}</h2>
      {lede && <p className="mt-1 max-w-3xl text-sm text-muted">{lede}</p>}
      <div className="mt-4">{children}</div>
    </section>
  );
}

export function Metric({
  label,
  value,
  detail,
  icon,
}: {
  label: string;
  value: string;
  detail: string;
  icon?: React.ReactNode;
}) {
  return (
    <section className="mg-glass home-metric-card">
      <h2 className="home-metric-top text-sm font-semibold text-ink">
        {icon}
        <span>{label}</span>
      </h2>
      <p className="home-metric-value">{value}</p>
      <p className="home-metric-detail">{detail}</p>
    </section>
  );
}

export function Button({
  variant = "primary",
  className = "",
  ...props
}: React.ComponentPropsWithRef<"button"> & { variant?: "primary" | "quiet" | "danger" | "pill" }) {
  const styles = {
    primary: "bg-accent text-on-accent hover:opacity-90",
    quiet: "border border-line bg-inset text-ink hover:bg-surface",
    danger: "border border-danger bg-danger-soft text-ink hover:opacity-90",
    pill: "mg-pill",
  }[variant];
  return (
    <button
      {...props}
      className={
        variant === "pill"
          ? `${styles} disabled:opacity-50 ${className}`
          : `inline-flex min-h-11 items-center justify-center gap-2 rounded-control px-3.5 text-sm font-semibold transition ${styles} disabled:opacity-50 ${className}`
      }
    />
  );
}

export function Field({
  label,
  hint,
  error,
  children,
}: {
  label: string;
  hint?: string;
  error?: string;
  children: React.ReactNode;
}) {
  return (
    <label className="block text-sm">
      <span className="font-medium text-ink">{label}</span>
      {hint && <span className="mt-0.5 block text-muted">{hint}</span>}
      <div className="mt-1">{children}</div>
      {error && (
        <span className="mt-1 block text-danger" role="alert">
          {error}
        </span>
      )}
    </label>
  );
}

export function Explain({ term, children }: { term: string; children: React.ReactNode }) {
  return (
    <details className="rounded-control border border-line bg-inset px-3 py-2 text-sm">
      <summary className="cursor-pointer font-medium text-ink">What “{term}” means</summary>
      <div className="mt-2 text-muted">{children}</div>
    </details>
  );
}
