import type { Metadata } from "next";
import Link from "next/link";
import { CalendarDays, Layers, ShieldCheck, Sparkles, Zap } from "lucide-react";
import { BrandMark, BrandWordmark } from "@/components/BrandMark";
import {
  Button,
  Explain,
  fieldClass,
  Field,
  GlassSurface,
  Metric,
  Notice,
  Panel,
  StatusChip,
} from "@/components/ui";

export const metadata: Metadata = {
  title: "Midnight Glass Design Reference · MonteCarlo",
  robots: { index: false, follow: false },
};

const paletteSwatches = [
  { name: "Midnight Canvas", hex: "#091a36 / #eaf3fd", role: "Dark / light backdrop" },
  { name: "Midnight Glass", hex: "#12284e / #ffffff", role: "Translucent card base" },
  { name: "Electric Cyan", hex: "#4de9f3 / #026e9b", role: "Primary action & forecast plot" },
  { name: "Soft Violet", hex: "#bc83ff / #6d4aff", role: "Upper-left lighting & explanations" },
  { name: "Positive", hex: "#b9e0a9 / #046c4e", role: "Covered / healthy status" },
  { name: "Warning", hex: "#f3d594 / #854d0e", role: "Reserve or review caution" },
  { name: "Danger", hex: "#ffc0b7 / #b91c1c", role: "Shortfall / error / negative" },
  { name: "Deep Ink", hex: "#f2f6ff / #0b1930", role: "High-contrast tabular text" },
];

export default function DesignReference() {
  return (
    <main className="workspace-main space-y-6">
      <Link href="/" className="inline-flex min-h-11 items-center text-sm font-semibold text-accent hover:underline">
        ← Back to workspace
      </Link>

      <header className="workspace-page-heading">
        <h1>Midnight Glass Design Reference</h1>
        <p>
          Shared atmospheric lighting, translucent glass tiers, provisional M branding, and accessible controls using
          illustrative synthetic examples only.
        </p>
      </header>

      <Panel
        title="Brand identity (provisional geometric M)"
        lede="Replaces the retired eco-style leaf icon across header, navigation rail, and PWA icons. Marked as provisional candidate art from the implementation kit until final artwork is approved."
      >
        <div className="grid gap-4 sm:grid-cols-3">
          <div className="rounded-panel border border-line bg-inset p-4">
            <p className="mb-3 text-xs font-semibold uppercase tracking-wider text-muted">Expanded rail lockup</p>
            <BrandWordmark />
          </div>
          <div className="rounded-panel border border-line bg-inset p-4">
            <p className="mb-3 text-xs font-semibold uppercase tracking-wider text-muted">Monochrome mark</p>
            <div className="flex items-center gap-4 text-ink">
              <BrandMark size={36} framed={false} monochrome />
              <BrandMark size={24} framed={false} monochrome />
              <BrandMark size={18} framed={false} monochrome />
            </div>
          </div>
          <div className="rounded-panel border border-line bg-inset p-4">
            <p className="mb-3 text-xs font-semibold uppercase tracking-wider text-muted">Compact badge scale</p>
            <div className="flex items-center gap-4">
              <BrandMark size={41} />
              <BrandMark size={34} />
              <BrandMark size={24} />
            </div>
          </div>
        </div>
      </Panel>

      <Panel
        title="Core atmospheric & semantic palette"
        lede="Cyan and violet provide atmospheric illumination and forecast depth; positive, warning, and danger states remain semantically independent."
      >
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {paletteSwatches.map((swatch) => (
            <div key={swatch.name} className="rounded-panel border border-line bg-inset p-3">
              <p className="text-sm font-semibold text-ink">{swatch.name}</p>
              <p className="mt-1 font-mono text-xs text-muted">{swatch.hex}</p>
              <p className="mt-1 text-xs text-muted">{swatch.role}</p>
            </div>
          ))}
        </div>
      </Panel>

      <Panel
        title="Material hierarchy"
        lede="Surfaces step down from illuminated signature glass on the primary spending room hero to calm high-legibility quiet surfaces for tables and sustained form work."
      >
        <div className="grid gap-4 md:grid-cols-2">
          <GlassSurface tier="signature">
            <div className="mg-art-clip" aria-hidden="true">
              <img src="/assets/hero-wave.svg" alt="" className="mg-hero-wave" />
            </div>
            <div className="home-card-heading">
              <Layers size={22} aria-hidden="true" />
              <span>Signature glass · Spending hero</span>
            </div>
            <p className="home-hero-value text-3xl sm:text-4xl">$1,514.10</p>
            <p className="text-sm text-muted">Upper-left violet glow, lower-right cyan rim, masked decorative wave.</p>
            <div className="mt-3">
              <span className="mg-pill">
                <Zap size={14} aria-hidden="true" /> Within your plan
              </span>
            </div>
          </GlassSurface>

          <GlassSurface tier="standard">
            <div className="home-card-heading">
              <CalendarDays size={20} aria-hidden="true" />
              <span>Standard glass · Charts &amp; schedules</span>
            </div>
            <p className="mt-2 text-sm text-muted">
              Semi-transparent fill with 1px glass rim, subtle cyan edge reflection, and crisp foreground contrast.
            </p>
          </GlassSurface>

          <GlassSurface tier="violet">
            <div className="mg-art-clip" aria-hidden="true">
              <img src="/assets/hero-wave.svg" alt="" className="mg-how-wave" />
            </div>
            <div className="home-card-heading">
              <Sparkles size={20} className="text-mg-violet" aria-hidden="true" />
              <span>Violet glass · Explanations</span>
            </div>
            <p className="mt-2 text-sm text-muted">
              Used for concise model guidance and explanations while keeping readable contrast under light and dark themes.
            </p>
          </GlassSurface>

          <GlassSurface tier="quiet">
            <div className="home-card-heading">
              <ShieldCheck size={20} aria-hidden="true" />
              <span>Quiet surface · Dense workflows</span>
            </div>
            <p className="mt-2 text-sm text-muted">
              Higher-opacity glass for transaction tables, bill templates, budget targets, and settings forms.
            </p>
          </GlassSurface>
        </div>
      </Panel>

      <section className="grid gap-3 sm:grid-cols-3" aria-label="Financial metric cards">
        <Metric label="Recorded cash" value="$1,240.50" detail="Example amount as of today." />
        <Metric label="Reserve" value="$300.00" detail="Kept aside in your plan." />
        <Metric label="Projected low point" value="—" detail="Forecast withheld until the schedule is entered." />
      </section>

      <Panel title="Feedback and status chips" lede="Every status pairs an icon and text label so meaning never relies on hue alone.">
        <div className="mb-4 flex flex-wrap gap-2">
          <StatusChip tone="ok">On track</StatusChip>
          <StatusChip tone="warning">Review needed</StatusChip>
          <StatusChip tone="danger">Shortfall</StatusChip>
          <StatusChip tone="info">Upcoming</StatusChip>
          <StatusChip tone="accent">90-day plan</StatusChip>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <Notice title="Empty activity">No entries match the selected filters.</Notice>
          <Notice tone="ok" title="Entry saved">The browser confirmed this change.</Notice>
          <Notice tone="warning" title="Saved ledger changed">Reload before making another change.</Notice>
          <Notice tone="danger" title="Calculation failed">No spending estimate is available.</Notice>
        </div>
      </Panel>

      <Panel title="Controls, fields, and disclosures">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Amount" hint="Enter dollars and cents.">
            <input className={fieldClass} inputMode="decimal" placeholder="0.00" />
          </Field>
          <Field label="Example invalid amount" error="Use at most two decimal places.">
            <input className={fieldClass} inputMode="decimal" defaultValue="20.005" aria-invalid="true" />
          </Field>
          <div className="flex flex-wrap gap-2">
            <Button type="button">Primary action</Button>
            <Button type="button" variant="quiet">Secondary</Button>
            <Button type="button" variant="pill">Pill action</Button>
            <Button type="button" disabled>Saving…</Button>
          </div>
          <Explain term="recorded cash">The total of posted entries through today.</Explain>
        </div>
      </Panel>
    </main>
  );
}
