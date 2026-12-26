"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AdvancedView } from "@/components/AdvancedView";
import { BillsView } from "@/components/BillsView";
import { BudgetView } from "@/components/BudgetView";
import { FutureView } from "@/components/FutureView";
import { Header } from "@/components/Header";
import { HomeView, type HomeForecast } from "@/components/HomeView";
import { MoneyView, type PurchaseToRecord } from "@/components/MoneyView";
import { PlanView } from "@/components/PlanView";
import { DataTools } from "@/components/DataTools";
import { PilotTimer } from "@/components/PilotTimer";
import { SubscriptionExercise } from "@/components/SubscriptionExercise";
import { GoalCheck, SafetySetup } from "@/components/DailyTools";
import { PlanningLab } from "@/components/PlanningLab";
import { DecisionFile } from "@/components/DecisionFile";
import { ImportPanel } from "@/components/ImportPanel";
import { SyncModal, type SettingsRecoveryOutcome } from "@/components/SyncModal";
import { Notice } from "@/components/ui";
import { DEFAULT_ASSUMPTIONS, encodeAssumptions, type Assumptions } from "@/lib/assumptions";
import {
  ASSUMPTIONS_STORAGE_KEY,
  loadAssumptions,
  parseSavedAssumptions,
  saveAssumptions,
  type AssumptionsLoadResult,
} from "@/lib/assumptions-persistence";
import {
  BUDGET_TARGETS_KEY,
  EMPTY_TARGETS,
  loadBudgetTargets,
  saveBudgetTargets,
  type BudgetTargets,
} from "@/lib/budget-targets";
import { serializeSettingsProfile, type SettingsProfile } from "@/lib/settings-profile";
import { type EditResult } from "@/lib/ledger-edits";
import { formatMoney } from "@/lib/money-format";
import {
  DEMO_MODE_KEY,
  isDemoLedger,
  LEDGER_STORAGE_KEY,
  resolveSettingsReview,
  saveLedgerChange,
  TRANSFER_STORAGE_KEY,
  type LedgerChangeOptions,
} from "@/lib/persistence";
import { readSettingsReview, SETTINGS_REVIEW_STORAGE_KEY } from "@/lib/settings-review";
import {
  beyondWindowBillNotice,
  buildInsights,
  categoryOverages,
  describePosition,
  spendingCaution,
  slicePlan,
  spendingDeltaNote,
  spendingGuidanceIssue,
  spendingLastMonth,
  spendingThisMonth,
  transactionSumCents,
} from "@/lib/present";
import { evaluateLedger, planningMarginCents, spendEstimateCents } from "@/lib/scenarios";
import { SECTION_LABEL, SECTION_QUESTION, sectionFromHash, type Section } from "@/lib/sections";
import { PersistenceResult, VAULT_ID_STORAGE_KEY } from "@/lib/sync-state";
import { SAMPLE_LEDGER_STATE, type LedgerState } from "@/lib/types";
import { computeOverdueObligations } from "@/lib/overdue";
import { useFinancialDate } from "@/lib/use-financial-date";
import { parseLedgerState } from "@/lib/validate";

const THEME_KEY = "mc-theme";
/**
 * A second submission in the same tab must fail immediately instead of queuing
 * behind the first. Otherwise both edits are built from the same visible ledger,
 * the second compares against a raw snapshot that the first has already replaced,
 * and the conflict surfaces only after the form has erased the user's draft.
 */
const BUSY_SAVE_MESSAGE =
  "Another ledger change is still being saved. Wait for it to finish before trying again. Nothing was saved by this attempt.";

const SETTINGS_SAVE_BUSY =
  "Financial settings are still being saved. Wait for that save to finish before trying again.";

const HOME_ONBOARDING_DRAFT_KEY = "home:onboarding";
const ADVANCED_SETTINGS_DRAFT_KEY = "advanced:assumptions";

/**
 * A failed save leaves its submitted values in the form's component state.
 * Section navigation unmounts that state, so leaving must be an explicit choice.
 */
const UNSAVED_DRAFT_LEAVE_MESSAGE =
  "A change here was not saved. If you leave this section now, the unsaved draft and any values you typed will be discarded. Choose Cancel to stay and keep the draft. Reloading also discards it.";

const UNSAVED_DRAFT_RELOAD_MESSAGE =
  "Reloading discards any open drafts. Choose Cancel to stay and copy your draft first.";

/**
 * A replacement is authorized against a durable snapshot, not against the
 * forms on screen. A submitted draft that failed is still only component state,
 * so replacing the ledger must be an explicit decision to drop it.
 */
const REPLACEMENT_DISCARD_DRAFT_MESSAGE =
  "A change here was not saved. A successful replacement will discard the unsaved draft. Choose OK to continue with replacement, or Cancel to keep the draft and stop.";

const REPLACEMENT_CANCELLED_MESSAGE =
  "Replacement cancelled to keep an unsaved form draft. Nothing was saved. Close Sync to keep or copy the draft before trying again.";

const DEMO_RESET_MESSAGE =
  "Replace this ledger with the sample demo data? Keep a backup and your vault ID first. This disconnects your vault and discards local entries and open drafts.";

const LEDGER_RECOVERY_REQUIRED =
  "The last write could not be verified. Keep a copy of the previous ledger and inspect what is saved before retrying.";

type LedgerFreshness = "current" | "changed" | "unreadable" | "indeterminate";

/**
 * After a pull, the ledger may be newer than the browser's financial settings.
 * A missing or unreadable portable profile must withhold spending guidance until
 * the person reviews the settings; default assumptions are never substituted
 * silently for a recovered plan.
 */
type SettingsRecovery =
  | { status: "none" }
  | { status: "missing"; message: string }
  | { status: "applied"; message: string }
  | { status: "kept"; message: string };

interface SettingsView {
  values: Assumptions;
  /** Exact bytes underlying this view, including an explicitly displayed invalid record. */
  expectedRaw: string | null;
  problem: { error: string; raw: string | null; indeterminate?: true } | null;
}

function warnBeforeLeavingWhileSaving(event: BeforeUnloadEvent) {
  event.preventDefault();
  event.returnValue = "";
}

function browserStorage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export default function Home() {
  const [state, setState] = useState<LedgerState>(SAMPLE_LEDGER_STATE);
  const [undo, setUndo] = useState<{before: LedgerState; after: LedgerState}>();
  const [usingDemo, setUsingDemo] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reserveSaveFailed, setReserveSaveFailed] = useState(false);
  const [saveWarning, setSaveWarning] = useState<string | null>(null);
  const [settings, setSettings] = useState<SettingsView>({
    values: DEFAULT_ASSUMPTIONS,
    expectedRaw: null,
    problem: null,
  });
  const { values: assumptions, problem: assumptionsProblem } = settings;
  const [assumptionsWarning, setAssumptionsWarning] = useState<string | null>(null);
  /** True only when this browser has explicitly saved decision-critical settings. */
  const [hasSavedDecisionSettings, setHasSavedDecisionSettings] = useState(false);
  const [settingsRecovery, setSettingsRecovery] = useState<SettingsRecovery>({ status: "none" });
  /** Token of the durable review guard this page is holding; null when it loaded as corrupt. */
  const [settingsReviewToken, setSettingsReviewToken] = useState<string | null>(null);
  /** Exact guard bytes this page displayed; required to recover a corrupt guard. */
  const [settingsReviewRaw, setSettingsReviewRaw] = useState<string | null>(null);
  const [storedRaw, setStoredRaw] = useState<string | null>(null);
  // Storage events and the write completion handler need the latest adopted
  // snapshot even before React renders the corresponding state.
  const displayedRawRef = useRef<string | null>(null);
  const displayedDemoRef = useRef(false);
  const [ledgerFreshness, setLedgerFreshness] = useState<LedgerFreshness>("current");
  const rollbackUnverifiedRef = useRef(false);
  const [isLoaded, setIsLoaded] = useState(false);
  const [vaultGeneration, setVaultGeneration] = useState(0);
  const [isSyncModalOpen, setIsSyncModalOpen] = useState(false);
  const [currentVaultId, setCurrentVaultId] = useState<string | undefined>();
  const [section, setSection] = useState<Section>("home");
  const [openStarter, setOpenStarter] = useState(false);
  const historyPosition = useRef(0);
  const activitySearchRequest = useRef(0);
  const [activitySearch, setActivitySearch] = useState<{ text: string; request: number }>();
  const [purchaseToRecord, setPurchaseToRecord] = useState<PurchaseToRecord>();
  const [targets, setTargets] = useState<BudgetTargets>(EMPTY_TARGETS);
  const [targetWarning, setTargetWarning] = useState<string | null>(null);
  const [theme, setTheme] = useState<"light" | "dark">("light");
  const [themePreference, setThemePreference] = useState<"light" | "dark" | "system">("system");
  const [privacy, setPrivacy] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [isSavingSettings, setIsSavingSettings] = useState(false);
  const savesPending = isSaving || isSavingSettings;
  // Remounts the section panes after a verified replacement. Form state can act
  // on a replacement's payment IDs and recurrence slots, so a stale draft must
  // never survive into a ledger it was not typed against.
  const [ledgerViewGeneration, setLedgerViewGeneration] = useState(0);
  const writeInFlightRef = useRef(false);
  const settingsWriteInFlightRef = useRef(false);
  const settingsRecoveryStatusRef = useRef<SettingsRecovery["status"]>("none");
  // Keys of forms whose last submitted save failed. A key is added only after a
  // real persistence failure and removed by that same form's next success.
  const failedDraftKeysRef = useRef<Set<string>>(new Set());

  // Guard native close/reload while any save is pending, or afterward if this
  // tab may hold the only copy of the pre-write ledger.
  useEffect(() => {
    return () => window.removeEventListener("beforeunload", warnBeforeLeavingWhileSaving);
  }, []);

  const showReadSettings = useCallback((loaded: AssumptionsLoadResult, fromOtherTab = false) => {
    if (!loaded.ok) {
      setSettings((current) => {
        // A new unreadable check does not resolve a prior uncertain write.
        if (loaded.raw === null && current.problem?.indeterminate) return current;
        return {
          ...current,
          expectedRaw: loaded.raw ?? current.expectedRaw,
          problem: { error: loaded.error, raw: loaded.raw },
        };
      });
      setAssumptionsWarning(null);
      return;
    }
    setSettings({ values: loaded.assumptions, expectedRaw: loaded.raw, problem: null });
    if (loaded.migrated) {
      // Legacy records are loaded read-only until the user saves explicitly.
      setAssumptionsWarning("Older financial settings were loaded. Save under Advanced to update their format.");
    } else if (fromOtherTab) {
      setAssumptionsWarning(loaded.raw === null
        ? "Financial settings were removed in another tab. Default assumptions are now active."
        : "Financial settings were updated in another tab.");
    } else {
      setAssumptionsWarning(loaded.warning);
    }
  }, []);

  useEffect(() => {
    const loadedSettings = loadAssumptions(browserStorage());
    showReadSettings(loadedSettings);
    setHasSavedDecisionSettings(loadedSettings.ok && loadedSettings.raw !== null);

    try {
      const saved = localStorage.getItem(LEDGER_STORAGE_KEY);
      if (saved !== null) {
        displayedRawRef.current = saved;
        setStoredRaw(saved);
        let parsed: unknown;
        try {
          parsed = JSON.parse(saved);
        } catch {
          setLoadError("The saved ledger is not valid JSON. Your raw data is preserved on this device.");
          setIsLoaded(true);
          return;
        }
        const validated = parseLedgerState(parsed);
        if (!validated.ok) {
          setLoadError(
            `The saved ledger could not be loaded (${validated.error}). Your raw data is preserved on this device.`
          );
          setIsLoaded(true);
          return;
        }
        setState(validated.state);
        displayedDemoRef.current = isDemoLedger(localStorage);
        setUsingDemo(displayedDemoRef.current);
      } else {
        displayedDemoRef.current = true;
        setUsingDemo(true);
      }
      const savedVault = localStorage.getItem(VAULT_ID_STORAGE_KEY);
      if (savedVault) setCurrentVaultId(savedVault);
      const budget = loadBudgetTargets(localStorage);
      setTargets(budget.targets);
      setTargetWarning(budget.warning);
      const preference = localStorage.getItem(THEME_KEY);
      if (preference === "light" || preference === "dark") setThemePreference(preference);

      // A vault restore writes this guard in the same bundle as the ledger. It
      // must survive a reload, a tab close, or a storage event until settings
      // are applied for that restore or explicitly reviewed.
      const review = readSettingsReview(localStorage);
      if (review.status === "valid") {
        setSettingsReviewToken(review.guard.token);
        setSettingsReviewRaw(review.raw);
        setSettingsRecovery({
          status: "missing",
          message:
            "A vault restore did not confirm its financial settings. Review the plan window and reserve before spending guidance is shown.",
        });
      } else if (review.status === "corrupt") {
        setSettingsReviewToken(null);
        setSettingsReviewRaw(review.raw);
        setSettingsRecovery({
          status: "missing",
          message:
            "The saved financial-settings review record could not be read. Review the settings before spending guidance is shown.",
        });
      }
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : "unknown error";
      setLoadError(`Local storage is unavailable (${message}). Changes cannot be persisted safely.`);
    }
    const storedTheme = document.documentElement.getAttribute("data-theme");
    setTheme(storedTheme === "dark" ? "dark" : "light");
    const fromHash = sectionFromHash(window.location.hash);
    if (fromHash) setSection(fromHash);
    historyPosition.current = window.history.state?.mcLedgerPosition ?? 0;
    window.history.replaceState({ ...window.history.state, mcLedgerPosition: historyPosition.current }, "");
    setIsLoaded(true);
  }, [showReadSettings]);

  useEffect(() => {
    if (!isLoaded) return;
    const system = window.matchMedia("(prefers-color-scheme: dark)");
    function applyAppearance() {
      const active = themePreference === "system" ? (system.matches ? "dark" : "light") : themePreference;
      document.documentElement.setAttribute("data-theme", active);
      setTheme(active);
    }
    applyAppearance();
    system.addEventListener("change", applyAppearance);
    return () => system.removeEventListener("change", applyAppearance);
  }, [isLoaded, themePreference]);

  const refreshLedgerFreshness = useCallback(() => {
    // Rereading matching ledger bytes alone cannot verify vault metadata or a
    // failed rollback. Keep the prior snapshot available until explicit reload.
    if (rollbackUnverifiedRef.current) return;
    try {
      const storage = browserStorage();
      if (!storage) throw new Error("Browser storage unavailable");
      const durable = storage.getItem(LEDGER_STORAGE_KEY);
      const matches = durable === displayedRawRef.current &&
        (durable === null || isDemoLedger(storage) === displayedDemoRef.current);
      setLedgerFreshness(matches ? "current" : "changed");
    } catch {
      setLedgerFreshness("unreadable");
    }
  }, []);

  useEffect(() => {
    if (!isLoaded || loadError) return;
    function receiveLedger(event: StorageEvent) {
      if (event.key === LEDGER_STORAGE_KEY || event.key === DEMO_MODE_KEY || event.key === null) refreshLedgerFreshness();
    }
    function onVisible() {
      if (document.visibilityState === "visible") refreshLedgerFreshness();
    }
    // Check the actual durable bytes, not a possibly delayed event payload.
    window.addEventListener("storage", receiveLedger);
    window.addEventListener("focus", refreshLedgerFreshness);
    window.addEventListener("pageshow", refreshLedgerFreshness);
    document.addEventListener("visibilitychange", onVisible);
    refreshLedgerFreshness();
    return () => {
      window.removeEventListener("storage", receiveLedger);
      window.removeEventListener("focus", refreshLedgerFreshness);
      window.removeEventListener("pageshow", refreshLedgerFreshness);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [isLoaded, loadError, refreshLedgerFreshness]);

  useEffect(() => {
    function receiveAssumptions(event: StorageEvent) {
      if (event.key !== ASSUMPTIONS_STORAGE_KEY && event.key !== null) return;
      // Storage events may be delivered out of order; the durable key is the source of truth,
      // not the event's historical newValue payload.
      const loaded = loadAssumptions(browserStorage());
      showReadSettings(loaded, true);
      setHasSavedDecisionSettings(loaded.ok && loaded.raw !== null);
    }

    window.addEventListener("storage", receiveAssumptions);
    return () => window.removeEventListener("storage", receiveAssumptions);
  }, [showReadSettings]);

  useEffect(() => {
    settingsRecoveryStatusRef.current = settingsRecovery.status;
  }, [settingsRecovery.status]);

  useEffect(() => {
    function receiveReview(event: StorageEvent) {
      if (event.key !== SETTINGS_REVIEW_STORAGE_KEY && event.key !== null) return;
      const incoming = readSettingsReview(browserStorage());
      // A removal or replacement must never erase the guard this tab already
      // displayed. Keep its known identity and let the explicit review/reload
      // decide; a newer valid guard is adopted only when this tab is not gated.
      if (incoming.status === "absent") return;
      if (settingsRecoveryStatusRef.current === "missing") return;
      if (incoming.status === "valid") {
        setSettingsReviewToken(incoming.guard.token);
        setSettingsReviewRaw(incoming.raw);
        setSettingsRecovery({
          status: "missing",
          message:
            "A vault restore did not confirm its financial settings. Review the plan window and reserve before spending guidance is shown.",
        });
      } else {
        setSettingsReviewToken(null);
        setSettingsReviewRaw(incoming.raw);
        setSettingsRecovery({
          status: "missing",
          message:
            "The saved financial-settings review record could not be read. Review the settings before spending guidance is shown.",
        });
      }
    }
    window.addEventListener("storage", receiveReview);
    return () => window.removeEventListener("storage", receiveReview);
  }, []);

  const asOf = useFinancialDate();
  const settingsRecoveryMissing = settingsRecovery.status === "missing";
  // A verified ledger can still tell us what is posted through today, even
  // when its forecast settings are awaiting review.
  const cashDuringReview = settingsRecoveryMissing && ledgerFreshness === "current" &&
    transactionSumCents(state.transactions) === state.current_balance_cents
    ? transactionSumCents(state.transactions.filter((transaction) => transaction.date <= asOf))
    : null;
  const evaluation = useMemo(
    () => !isLoaded || loadError || assumptionsProblem || ledgerFreshness !== "current" || settingsRecoveryMissing
      ? null
      : evaluateLedger(state, asOf, assumptions),
    [isLoaded, loadError, state, asOf, assumptions, assumptionsProblem, ledgerFreshness, settingsRecoveryMissing]
  );
  const recentActivity = useMemo(() => state.transactions
    .filter((entry) => entry.date <= asOf)
    .reverse()
    .sort((a, b) => b.date.localeCompare(a.date))
    .slice(0, 5), [state.transactions, asOf]);
  const currentSpend = useMemo(() => spendingThisMonth(state.transactions, asOf), [state.transactions, asOf]);
  const previousSpend = useMemo(() => spendingLastMonth(state.transactions, asOf), [state.transactions, asOf]);
  const overdue = useMemo(() => computeOverdueObligations(state, asOf), [state, asOf]);

  function recordDraftOutcome(draftKey: string | undefined, failed: boolean) {
    if (!draftKey) return;
    if (failed) failedDraftKeysRef.current.add(draftKey);
    else failedDraftKeysRef.current.delete(draftKey);
  }

  /**
   * A row-level Cancel is an explicit decision to discard that one draft.
   * Remove only its marker so leaving the section no longer prompts, without
   * dropping markers for other forms or other rows that still hold a draft.
   */
  function discardFailedDraft(draftKey: string) {
    failedDraftKeysRef.current.delete(draftKey);
  }

  /**
   * Only a replacement that storage has verified may drop form drafts. The old
   * pane is unmounted rather than reconciled, because a replacement can reuse a
   * payment ID or slot that an old draft would otherwise still target.
   */
  function showReplacedLedger(nextState: LedgerState, demo = false) {
    showSavedLedger(nextState, demo);
    failedDraftKeysRef.current.clear();
    setReserveSaveFailed(false);
    setPurchaseToRecord(undefined);
    setLedgerViewGeneration((current) => current + 1);
  }

  const navigate = useCallback((next: Section, options?: { purchase?: PurchaseToRecord; setup?: true }, restore = false) => {
    // Navigation is held until the durable result is known so a pending save
    // cannot be mistaken for an abandoned draft or hidden behind another section.
    if (writeInFlightRef.current || settingsWriteInFlightRef.current) return false;
    if (next === section) {
      if (next === "money" && options) document.getElementById("money-entry-amount")?.focus();
      return true;
    }
    // Every section change goes through here, including header and insight
    // links. Only an explicit confirmation may discard a failed form draft.
    if (failedDraftKeysRef.current.size > 0) {
      if (!window.confirm(UNSAVED_DRAFT_LEAVE_MESSAGE)) return false;
      failedDraftKeysRef.current.clear();
      setSaveWarning(null);
    }
    setPurchaseToRecord(options?.purchase);
    if (next !== "money") setActivitySearch(undefined);
    setOpenStarter(options?.setup ?? false);
    setSection(next);
    if (!restore) {
      const url = `${window.location.pathname}${window.location.search}#${next}`;
      historyPosition.current += 1;
      window.history.pushState({ ...window.history.state, mcLedgerPosition: historyPosition.current }, "", url);
    }
    requestAnimationFrame(() => {
      const amount = options && document.getElementById(options.setup ? "home-opening-balance" : "money-entry-amount");
      if (amount) amount.focus();
      else {
        window.scrollTo(0, 0);
        document.getElementById("content")?.focus({ preventScroll: true });
      }
    });
    return true;
  }, [section]);

  function searchActivity(query: string) {
    if (!navigate("money")) return;
    setActivitySearch({ text: query, request: ++activitySearchRequest.current });
    requestAnimationFrame(() => document.getElementById("money-activity-search")?.focus());
  }

  useEffect(() => {
    if (!isLoaded || loadError) return;
    function restoreSection(event: PopStateEvent) {
      const next = sectionFromHash(window.location.hash) ?? "home";
      const position = event.state?.mcLedgerPosition;
      if (navigate(next, undefined, true)) {
        if (typeof position === "number") historyPosition.current = position;
      } else if (typeof position === "number" && position !== historyPosition.current) {
        // Stay on the previous history entry without discarding forward history.
        window.history.go(historyPosition.current - position);
      } else {
        window.history.replaceState(
          { ...window.history.state, mcLedgerPosition: historyPosition.current },
          "",
          `${window.location.pathname}${window.location.search}#${section}`,
        );
      }
    }
    window.addEventListener("popstate", restoreSection);
    return () => window.removeEventListener("popstate", restoreSection);
  }, [isLoaded, loadError, navigate, section]);

  function reloadLedger() {
    if (writeInFlightRef.current || settingsWriteInFlightRef.current) return;
    const warning = rollbackUnverifiedRef.current
      ? "Reloading discards the previous ledger and open drafts held by this tab. Export the previous ledger and copy any drafts first. Reload and inspect the saved ledger anyway?"
      : ledgerFreshness !== "current" || failedDraftKeysRef.current.size > 0
        ? UNSAVED_DRAFT_RELOAD_MESSAGE
        : null;
    if (warning && !window.confirm(warning)) return;
    // The explicit recovery confirmation already covers the loss of this copy.
    window.removeEventListener("beforeunload", warnBeforeLeavingWhileSaving);
    window.location.reload();
  }

  function retryPage(event: React.MouseEvent<HTMLAnchorElement>) {
    event.preventDefault();
    reloadLedger();
  }

  function chooseTheme(next: "light" | "dark" | "system") {
    try {
      if (next === "system") localStorage.removeItem(THEME_KEY);
      else localStorage.setItem(THEME_KEY, next);
    } catch {
      // Theme preference is cosmetic. A storage failure does not change the ledger.
    }
    setThemePreference(next);
  }

  function showSavedLedger(nextState: LedgerState, demo = false) {
    const raw = JSON.stringify(nextState);
    displayedRawRef.current = raw;
    setStoredRaw(raw);
    setUndo(undefined);
    setState(nextState);
    displayedDemoRef.current = demo;
    setUsingDemo(demo);
    setSaveWarning(null);
  }

  /**
   * The single owner for every ledger write in this tab.
   *
   * The guard is a ref rather than state so two handlers firing in the same
   * event loop turn cannot both pass it before React re-renders. The second
   * caller gets an immediate failure and keeps its draft instead of replacing
   * the first save with a snapshot built from the same stale ledger.
   */
  async function runLedgerWrite(
    operation: () => Promise<PersistenceResult>
  ): Promise<PersistenceResult> {
    if (rollbackUnverifiedRef.current) return { ok: false, error: LEDGER_RECOVERY_REQUIRED };
    if (settingsWriteInFlightRef.current) return { ok: false, error: SETTINGS_SAVE_BUSY };
    if (writeInFlightRef.current) {
      return { ok: false, error: BUSY_SAVE_MESSAGE };
    }
    writeInFlightRef.current = true;
    setIsSaving(true);
    window.addEventListener("beforeunload", warnBeforeLeavingWhileSaving);
    try {
      const result = await operation();
      if (!result.ok && result.indeterminate) {
        rollbackUnverifiedRef.current = true;
        setLedgerFreshness("indeterminate");
      } else {
        refreshLedgerFreshness();
      }
      return result;
    } finally {
      if (!rollbackUnverifiedRef.current) {
        window.removeEventListener("beforeunload", warnBeforeLeavingWhileSaving);
      }
      writeInFlightRef.current = false;
      setIsSaving(false);
    }
  }

  function confirmTransferRemoval() {
    try {
      const raw = localStorage.getItem(TRANSFER_STORAGE_KEY);
      if (raw === null || window.confirm("Replacing the ledger removes this browser’s separate transfer journal. Export it from Money first. Continue?")) return raw;
    } catch {
      setSaveWarning("Cannot check your transfer journal. Reload before replacing your ledger.");
    }
    return undefined;
  }

  async function handleUpdateState(nextState: LedgerState, starter?: Assumptions): Promise<PersistenceResult> {
    const saved = await runLedgerWrite(async () => {
      setSaveWarning(null);
      const expectedTransfers = starter ? confirmTransferRemoval() : null;
      if (expectedTransfers === undefined) return { ok: false, error: "Replacement cancelled." };
      const result = await saveLedgerChange(nextState, {
        expectedRaw: storedRaw,
        expectedDemo: usingDemo,
        demo: usingDemo && !starter,
        ...(starter ? {
          requireLock: true,
          settingsReview: { action: "clear" as const, localFile: true as const },
          expectedTransfers,
          replacementSettings: { expectedRaw: settings.expectedRaw, values: starter },
        } : {}),
      });
      if (result.ok && starter) {
        showReplacedLedger(nextState);
        setCurrentVaultId(undefined);
        setVaultGeneration(value => value + 1);
        setSettingsReviewToken(null);
        setSettingsReviewRaw(null);
        setSettingsRecovery({ status: "none" });
        setHasSavedDecisionSettings(true);
        setReserveSaveFailed(false);
        showReadSettings(parseSavedAssumptions(encodeAssumptions(starter)));
      } else if (result.ok) {
        showSavedLedger(nextState, usingDemo);
      }
      return result;
    });
    if (!saved.ok && !saved.indeterminate) {
      setSaveWarning(`${saved.error} Keep a copy of any unsaved details before reloading.`);
    }
    return saved;
  }

  async function handleApplyState(nextState: LedgerState, options: LedgerChangeOptions): Promise<PersistenceResult> {
    // Refuse before taking the lock: a declined discard must not queue a write
    // that could replace the ledger the person chose to keep their draft for.
    if (rollbackUnverifiedRef.current) return { ok: false, error: LEDGER_RECOVERY_REQUIRED };
    if (settingsWriteInFlightRef.current) return { ok: false, error: SETTINGS_SAVE_BUSY };
    if (writeInFlightRef.current) return { ok: false, error: BUSY_SAVE_MESSAGE };
    const confirmPlain = !options.vaultId && !options.settingsReview &&
      (!usingDemo || storedRaw !== null || currentVaultId || settingsRecoveryMissing || hasSavedDecisionSettings);
    const warnings = [
      failedDraftKeysRef.current.size > 0 ? REPLACEMENT_DISCARD_DRAFT_MESSAGE : "",
      confirmPlain ? `Replace this ledger and disconnect its vault? Keep the vault ID, password and a backup first. This plain file has no settings. Use this browser’s ${assumptions.horizonDays}-day forecast, ${formatMoney(assumptions.reserveCents)} reserve, risk settings and budget targets for the replacement?` : "",
    ].filter(Boolean);
    if (warnings.length && !window.confirm(warnings.join("\n\n"))) {
      return { ok: false, error: REPLACEMENT_CANCELLED_MESSAGE };
    }
    return runLedgerWrite(async () => {
      const expectedTransfers = confirmTransferRemoval();
      if (expectedTransfers === undefined) return { ok: false, error: "Replacement cancelled." };
      const saved = await saveLedgerChange(nextState, {
        ...options, expectedTransfers, demo: false, expectedDemo: usingDemo,
        requireLock: true,
        // A vault restore supplies its required guard. A local file import has no
        // vault relationship, so it clears a guard from the ledger it replaces.
        settingsReview: options.settingsReview
          ?? (options.vaultId ? undefined : { action: "clear", localFile: true }),
      });
      if (saved.ok) {
        showReplacedLedger(nextState);
        if (options.vaultId) {
          setCurrentVaultId(options.vaultId);
        } else {
          setCurrentVaultId(undefined);
          if (options.replacementSettings?.budget) {
            showReadSettings(parseSavedAssumptions(encodeAssumptions(options.replacementSettings.values)));
            setHasSavedDecisionSettings(true);
            setTargets(options.replacementSettings.budget.values);
            setTargetWarning(null);
            setSettingsReviewToken(null);
            setSettingsReviewRaw(null);
            setSettingsRecovery({ status: "applied", message: "Recovered settings from encrypted backup." });
          } else if (options.settingsReview?.action === "require" && options.settingsReview.localFile) {
            receiveSettingsRecovery({ status: "missing", reviewToken: options.settingsReview.token,
              message: "Checking settings from the backup before showing guidance." });
          } else {
            setSettingsReviewToken(null);
            setSettingsReviewRaw(null);
            setSettingsRecovery({ status: "none" });
          }
        }
      }
      return saved;
    });
  }

  async function saveAssumptionsForReview(
    nextAssumptions: Assumptions,
    fromRecovery = false
  ): Promise<string | null> {
    if (writeInFlightRef.current) return BUSY_SAVE_MESSAGE;
    if (settingsWriteInFlightRef.current) return SETTINGS_SAVE_BUSY;
    settingsWriteInFlightRef.current = true;
    setIsSavingSettings(true);
    setAssumptionsWarning(null);
    window.addEventListener("beforeunload", warnBeforeLeavingWhileSaving);
    try {
      // This expected value belongs to the settings rendered when the user
      // submitted, not to an asynchronous storage event that arrives later.
      const saved = await saveAssumptions(browserStorage(), nextAssumptions, settings.expectedRaw);
      if (saved.ok) {
        setReserveSaveFailed(false);
        showReadSettings(parseSavedAssumptions(saved.raw));
        setHasSavedDecisionSettings(true);
        return null;
      }
      if (saved.reason === "conflict") {
        // Adopt the checked saved values, not the submitted values. Advanced
        // continues overlaying its dirty fields for review before a retry.
        showReadSettings(parseSavedAssumptions(saved.raw), true);
      } else if (saved.reason === "indeterminate" || saved.reason === "unreadable") {
        const resultProblem: SettingsView["problem"] = saved.reason === "indeterminate"
          ? { error: saved.error, raw: null, indeterminate: true }
          : { error: saved.error, raw: null };
        setSettings((current) => ({
          ...current,
          problem: current.problem?.indeterminate && saved.reason === "unreadable"
            ? current.problem
            : resultProblem,
        }));
        // Show the uncertainty/unreadability once, in the page's recovery
        // notice. Keep an editor-level failure so this draft still has a guard.
        return "Your settings draft was kept. Check the saved settings before trying again.";
      }
      if (fromRecovery) setAssumptionsWarning(saved.error);
      return saved.error;
    } finally {
      if (!rollbackUnverifiedRef.current) {
        window.removeEventListener("beforeunload", warnBeforeLeavingWhileSaving);
      }
      settingsWriteInFlightRef.current = false;
      setIsSavingSettings(false);
    }
  }

  async function handleApplyAssumptions(
    nextAssumptions: Assumptions,
    fromRecovery = false,
    options: { skipReviewClear?: boolean } = {}
  ): Promise<string | null> {
    if (writeInFlightRef.current) return BUSY_SAVE_MESSAGE;
    if (settingsWriteInFlightRef.current) return SETTINGS_SAVE_BUSY;

    if (settingsRecovery.status !== "missing" || options.skipReviewClear) {
      return saveAssumptionsForReview(nextAssumptions, fromRecovery);
    }

    // Check the reviewed guard, save the settings and clear the guard under one
    // ledger lock. A newer restore cannot clear its guard between our check and
    // our write, and an older save cannot overwrite newer settings after it.
    const resolution = await resolveSettingsReview(
      {
        token: settingsReviewToken,
        expectedRaw: settingsReviewRaw,
        apply: async () => {
          const error = await saveAssumptionsForReview(nextAssumptions, fromRecovery);
          return error ? { ok: false, error } : { ok: true };
        },
      },
      browserStorage()
    );

    if (resolution.applied && resolution.cleared) {
      setSettingsReviewToken(null);
      setSettingsReviewRaw(null);
      setSettingsRecovery({
        status: "applied",
        message: "Financial settings were reviewed and saved in this browser after recovery.",
      });
      return null;
    }

    if (resolution.superseded) {
      const current = readSettingsReview(browserStorage());
      if (current.status === "absent") {
        // A newer restore/review resolved the guard. Do not overwrite its settings.
        setSettingsReviewToken(null);
        setSettingsReviewRaw(null);
        setSettingsRecovery({ status: "none" });
        showReadSettings(loadAssumptions(browserStorage()), true);
        const error =
          "A newer vault restore or settings review superseded this one. The current settings were loaded; review them before saving.";
        setAssumptionsWarning(error);
        return error;
      }
      // Keep this tab's reviewed identity. Do not adopt a newer guard from a
      // storage event or a racing restore; reload so the person reviews the
      // ledger and settings that actually replaced this one.
      const error =
        "A newer vault restore replaced the review you are looking at. These settings were not applied; reload and review the current ledger.";
      setSettingsRecovery({
        status: "missing",
        message:
          "A newer vault restore replaced this review. Reload to review the current ledger and financial settings before spending guidance is shown.",
      });
      setAssumptionsWarning(error);
      return error;
    }

    const current = readSettingsReview(browserStorage());
    if (current.status === "valid" || current.status === "corrupt") {
      setSettingsReviewToken(current.status === "valid" ? current.guard.token : null);
      setSettingsReviewRaw(current.raw);
    }
    const error = resolution.error
      ?? "Financial settings could not be confirmed. Review the saved settings before guidance is shown.";
    setSettingsRecovery({
      status: "missing",
      message: resolution.applied
        ? "Financial settings were saved, but the vault-restore review could not be cleared. Review the settings again before spending guidance is shown."
        : "Financial settings were not applied because the vault-restore review changed or could not be confirmed. Review the current settings.",
    });
    setAssumptionsWarning(error);
    return error;
  }

  /**
   * Apply settings recovered from the portable vault profile. The ledger was
   * already replaced, so this is the step that makes the recovered decision
   * inputs match the recovered records. A failed save leaves the guidance gate
   * closed; it never falls back to defaults silently.
   */
  async function handleApplyRecoveredSettings(profile: SettingsProfile): Promise<string | null> {
    // The restore caller already holds the ledger lock inside resolveSettingsReview.
    // skipReviewClear prevents re-entering it while still using the normal save path.
    const settingsError = await handleApplyAssumptions(profile.assumptions, true, {
      skipReviewClear: true,
    });
    if (settingsError) return settingsError;
    const savedTargets = saveBudgetTargets(browserStorage(), profile.budgetTargets);
    if (!savedTargets.ok) {
      setTargetWarning(savedTargets.error);
      // A target failure leaves the guard in place: the recovered profile is not
      // fully applied, so spending guidance must stay withheld until review.
      return savedTargets.error;
    }
    setTargets(profile.budgetTargets);
    setTargetWarning(null);
    return null;
  }

  function readSavedSettings() {
    if (writeInFlightRef.current || settingsWriteInFlightRef.current) return;
    showReadSettings(loadAssumptions(browserStorage()));
  }

  function receiveSettingsRecovery(outcome: SettingsRecoveryOutcome) {
    setSettingsRecovery(outcome);
    if (outcome.status === "missing") {
      setSettingsReviewToken(outcome.reviewToken);
      const current = readSettingsReview(browserStorage());
      setSettingsReviewRaw(
        current.status === "valid" || current.status === "corrupt" ? current.raw : null
      );
    } else if (outcome.status === "applied" || outcome.status === "kept") {
      setSettingsReviewToken(null);
      setSettingsReviewRaw(null);
    }
  }

  async function handleResetDemo() {
    if (rollbackUnverifiedRef.current) {
      setSaveWarning(LEDGER_RECOVERY_REQUIRED);
      return;
    }
    if (settingsWriteInFlightRef.current) {
      setSaveWarning(SETTINGS_SAVE_BUSY);
      return;
    }
    if (writeInFlightRef.current) {
      setSaveWarning(BUSY_SAVE_MESSAGE);
      return;
    }
    if (!confirm(DEMO_RESET_MESSAGE)) return;
    const expectedTransfers = confirmTransferRemoval();
    if (expectedTransfers === undefined) return;
    await runLedgerWrite(async () => {
      const result = await saveLedgerChange(SAMPLE_LEDGER_STATE, {
        expectedTransfers,
        expectedRaw: storedRaw,
        requireLock: true,
        settingsReview: { action: "clear", localFile: true },
        demo: true, expectedDemo: loadError ? undefined : usingDemo,
      });
      if (result.ok) {
        showReplacedLedger(SAMPLE_LEDGER_STATE, true);
        setCurrentVaultId(undefined);
        setVaultGeneration(value => value + 1);
        setLoadError(null);
        setSettingsReviewToken(null);
        setSettingsReviewRaw(null);
        setSettingsRecovery({ status: "none" });
      } else if (!result.indeterminate) {
        setSaveWarning(result.error);
      }
      return result;
    });
  }

  function handleExportJson() {
    if (usingDemo && !window.confirm(
      "This exports the sample household, not your finances. The file is not marked as sample data. Continue?"
    )) return;
    const previous = ledgerFreshness !== "current";
    const serialized = previous ? displayedRawRef.current : JSON.stringify(state, null, 2);
    if (serialized === null) return;
    const dataStr = "data:text/json;charset=utf-8," + encodeURIComponent(serialized);
    const downloadAnchor = document.createElement("a");
    downloadAnchor.setAttribute("href", dataStr);
    downloadAnchor.setAttribute("download", `montecarlo-ledger${usingDemo ? "-sample" : ""}${previous ? "-previous" : ""}-${asOf}.json`);
    document.body.appendChild(downloadAnchor);
    downloadAnchor.click();
    downloadAnchor.remove();
  }

  async function onEdit(result: EditResult, draftKey?: string): Promise<PersistenceResult> {
    if (!result.ok) {
      // A rejected edit was never submitted to storage, so it is not a saved draft.
      setSaveWarning(result.error);
      return { ok: false, error: result.error };
    }
    const saved = await handleUpdateState(result.state);
    if (saved.ok && section === "money" && draftKey !== "import") setUndo({before: state, after: result.state});
    recordDraftOutcome(draftKey, !saved.ok);
    return saved;
  }

  function openSync() {
    if (writeInFlightRef.current || settingsWriteInFlightRef.current) return;
    setIsSyncModalOpen(true);
  }

  function saveTargets(next: BudgetTargets): string | null {
    const saved = saveBudgetTargets(localStorage, next);
    if (!saved.ok) return saved.error;
    setTargets(next);
    setTargetWarning(null);
    return null;
  }

  let portableSettings: SettingsProfile | null = null;
  if (!assumptionsProblem) {
    try {
      portableSettings = serializeSettingsProfile(assumptions, targets);
    } catch {
      portableSettings = null;
    }
  }

  // Keep the live region mounted so pending saves are announced when they start.
  const savingNotice = (
    <div role="status" aria-live="polite" className={savesPending ? undefined : "sr-only"}>
      {isSaving && (
        <Notice tone="info" title="Saving your ledger change">
          Keep this tab open until the browser confirms the change is stored. Your draft stays in this section until then.
        </Notice>
      )}
      {isSavingSettings && (
        <Notice tone="info" title="Saving financial settings">
          Keep this tab open until the browser has checked the saved settings.
        </Notice>
      )}
    </div>
  );

  if (!isLoaded) {
    return (
      <div key="loading-workspace" className="workspace-frame" aria-busy="true">
        <p role="status" className="sr-only">Loading your finances…</p>
        <div className="workspace-rail" aria-hidden="true">
          <span className="workspace-loading-bar h-8 w-3/4" />
        </div>
        <div className="workspace-toolbar workspace-loading-toolbar" aria-hidden="true">
          <span className="workspace-loading-bar h-6 w-28" />
        </div>
        <div className="workspace-main space-y-4" aria-hidden="true">
          <span className="workspace-loading-bar h-10 w-36" />
          <span className="workspace-loading-bar h-5 w-48" />
          <div className="home-dashboard">
            <span className="workspace-loading-bar h-56" />
            <span className="workspace-loading-bar h-56" />
          </div>
        </div>
      </div>
    );
  }

  // Keep form and export access without treating this tab's previous copy as
  // current. Only a verified matching ledger is evaluated for forecasts.
  const ledgerProblem = ledgerFreshness === "current" ? null : (
    <section className="space-y-3 rounded-2xl border border-warning bg-warning-soft p-4">
      <h2 className="text-lg font-semibold">
        {ledgerFreshness === "indeterminate"
          ? "Saved ledger could not be verified"
          : ledgerFreshness === "changed"
            ? "Saved ledger changed"
            : "Saved ledger could not be read"}
      </h2>
      <p role="alert" className="text-sm">
        {ledgerFreshness === "indeterminate"
          ? "Some or all of the last change may have persisted. Forecasts, ledger writes, and Sync are paused in this tab."
          : "This tab can no longer verify that its ledger is current. Forecasts are paused; edits based on the previous copy cannot overwrite newer saved data."}
      </p>
      <p className="text-sm text-muted">
        {!loadError && "Entries shown below are from the previous view. "}
        Copy any open drafts before reloading to inspect what is saved.
        {storedRaw !== null ? " Export the previous ledger first and keep the unencrypted copy private." : " This tab has no previous saved ledger to export."}
      </p>
      <div className="flex flex-wrap gap-2">
        {storedRaw !== null && (
          <button type="button" onClick={handleExportJson} className="inline-flex min-h-11 items-center rounded-lg border border-line bg-surface px-3 text-sm font-semibold">
            Export previous ledger
          </button>
        )}
        <button type="button" disabled={savesPending} onClick={reloadLedger} className="inline-flex min-h-11 items-center rounded-lg border border-line bg-surface px-3 text-sm font-semibold">
          Reload saved ledger
        </button>
      </div>
    </section>
  );

  if (loadError) {
    return (
      <div className="flex min-h-screen items-center justify-center p-6 text-ink">
        <div className="mg-glass-quiet w-full max-w-xl space-y-4 border-warning bg-warning-soft p-6">
          <h1 className="text-lg font-semibold">Saved Ledger Not Loaded</h1>
          <p className="text-sm">{loadError}</p>
          {savingNotice}
          {ledgerFreshness === "indeterminate" ? ledgerProblem : (
            <>
              <p className="text-sm text-muted">
                No forecast is shown because the stored financial data could not be validated. The app did not replace the data while loading.
              </p>
              {saveWarning && <Notice tone="warning" title="Not saved">{saveWarning}</Notice>}
              <div className="flex flex-wrap gap-3">
                {storedRaw !== null && (
                  <a
                    href={"data:text/json;charset=utf-8," + encodeURIComponent(storedRaw)}
                    download="montecarlo-ledger-recovery.json"
                    className="inline-flex min-h-11 items-center rounded-lg border border-line bg-surface px-3 text-sm font-semibold"
                  >
                    Download raw data
                  </a>
                )}
                <button
                  type="button"
                  disabled={savesPending}
                  onClick={handleResetDemo}
                  className="inline-flex min-h-11 items-center rounded-lg bg-accent px-3 text-sm font-semibold text-on-accent"
                >
                  Replace with sample data (explicit)
                </button>
                <a href="/" onClick={retryPage} className="inline-flex min-h-11 items-center rounded-lg border border-line bg-surface px-3 text-sm font-semibold">
                  Retry
                </a>
              </div>
            </>
          )}
        </div>
      </div>
    );
  }

  const forecastProblem = assumptionsProblem ? (
    <section className="space-y-4 rounded-2xl border border-warning bg-warning-soft p-6">
      <h2 className="text-lg font-semibold">Financial Settings Not Loaded</h2>
      <p className="text-sm" role="alert">{assumptionsProblem.error}</p>
      {assumptionsWarning && <p className="text-sm" role="status">{assumptionsWarning}</p>}
      <p className="text-sm text-muted">
        No forecast is shown until the saved settings can be checked or repaired. Reading the settings or choosing
        defaults does not change your ledger or discard open drafts.
      </p>
      {assumptionsProblem.raw !== null && (
        <a
          href={"data:text/json;charset=utf-8," + encodeURIComponent(assumptionsProblem.raw)}
          download="montecarlo-financial-settings-recovery.json"
          className="inline-flex min-h-11 items-center rounded-lg border border-line bg-surface px-3 text-sm font-semibold"
        >
          Download saved settings
        </a>
      )}
      <div className="flex flex-wrap gap-3">
        <button
          type="button"
          disabled={savesPending}
          onClick={readSavedSettings}
          className="inline-flex min-h-11 items-center rounded-lg border border-line bg-surface px-3 text-sm font-semibold"
        >
          Read saved settings
        </button>
        <button
          type="button"
          disabled={savesPending}
          onClick={() => void handleApplyAssumptions(DEFAULT_ASSUMPTIONS, true)}
          className="inline-flex min-h-11 items-center rounded-lg bg-accent px-3 text-sm font-semibold text-on-accent"
        >
          Use default financial assumptions
        </button>
        <a href="/" onClick={retryPage} className="inline-flex min-h-11 items-center rounded-lg border border-line bg-surface px-3 text-sm font-semibold">
          Retry
        </a>
      </div>
    </section>
  ) : evaluation?.status === "error" ? (
    <section className="space-y-4 rounded-2xl border border-danger bg-danger-soft p-6">
      <h2 className="text-lg font-semibold">Calculation Failed</h2>
      <p className="text-sm" role="alert">
        The financial engine could not evaluate this ledger, so no forecast, risk estimate, or safe-to-spend
        number is shown. You can still review saved entries and keep or correct open drafts.
      </p>
      <div className="rounded-lg border border-line bg-surface p-3 text-sm">
        <p>
          <span className="text-muted">Error code: </span>
          <code>{evaluation.code}</code>
        </p>
        <p className="mt-1 break-words">
          <span className="text-muted">Detail: </span>
          {evaluation.message}
        </p>
      </div>
      <p className="text-sm text-muted">
        This is usually caused by an edited ledger entry or an amount outside the supported range.
      </p>
      <div className="flex flex-wrap gap-3">
        <button
          type="button"
          disabled={savesPending}
          onClick={handleResetDemo}
          className="inline-flex min-h-11 items-center rounded-lg bg-accent px-3 text-sm font-semibold text-on-accent"
        >
          Reset to sample data
        </button>
        <a href="/" onClick={retryPage} className="inline-flex min-h-11 items-center rounded-lg border border-line bg-surface px-3 text-sm font-semibold">
          Retry
        </a>
      </div>
    </section>
  ) : null;

  const forecast = evaluation?.status === "ok" ? evaluation : null;
  const guidanceIssue = forecast && (reserveSaveFailed
    ? "Cash cushion changes were not saved. Retry the update below or reload to use saved settings."
    : saveWarning
      ? "An edit was not saved. Check the saved ledger before making a spending decision."
      : spendingGuidanceIssue(state, forecast.rows, asOf));
  const debtMinimums = forecast?.debtMinimums ?? [];
  const windowNotice = forecast && beyondWindowBillNotice(state, asOf, assumptions.horizonDays);
  const isForecastSection = section === "plan" || section === "future" || section === "advanced";
  const showGuidance = forecast !== null && guidanceIssue === null;
  const assumptionsChanged = JSON.stringify(assumptions) !== JSON.stringify(DEFAULT_ASSUMPTIONS);
  const needsSchedule = state.incomes.length === 0 && state.payments.length === 0;
  let homeForecast: HomeForecast | null = null;
  if (section === "home" && forecast) {
    const { outcome, rows } = forecast;
    const previewDays = Math.min(30, assumptions.horizonDays);
    const slice = slicePlan(rows, asOf, previewDays, outcome.startingBalanceCents);
    // The lead describes the same horizon that produced the cautious amount. A
    // 30-day preview must never make a 90-day conclusion say "nothing scheduled".
    const fullSlice = slicePlan(rows, asOf, assumptions.horizonDays, outcome.startingBalanceCents);
    const safeSpendCents = showGuidance ? spendEstimateCents(outcome) : null;
    const warning = spendingCaution(outcome);
    const actionableCents = warning && safeSpendCents !== null && safeSpendCents >= 0 ? null : safeSpendCents;
    const copy = describePosition({
      recordedBalanceCents: outcome.startingBalanceCents,
      scheduledIncomeCents: fullSlice.scheduledIncomeCents,
      scheduledBillCents: fullSlice.scheduledOutflowCents,
      netAdjustmentCents: fullSlice.netAdjustmentCents,
      plannedEndingCents: fullSlice.plannedEndingCents,
      windowDays: assumptions.horizonDays,
      safeSpendCents: actionableCents,
      reserveCents: outcome.reserveCents,
      quantileNum: outcome.quantileNum,
      quantileDen: outcome.quantileDen,
      runs: outcome.runs,
      isDemo: usingDemo,
      hasSchedule: fullSlice.events.length > 0,
      hasDebtMinimums: debtMinimums.length > 0,
    });
    const spendingNote =
      currentSpend.totalCents === 0 && previousSpend.totalCents === 0
        ? state.transactions.some((tx) => tx.type === "Expense")
          ? null
          : "No spending is recorded, so the budget cannot show where money went."
        : spendingDeltaNote(currentSpend.totalCents, previousSpend.totalCents);
    const insights = buildInsights({
      asOf,
      isDemo: usingDemo,
      incomeCount: state.incomes.length,
      paymentCount: state.payments.length,
      overdueCount: overdue.count,
      overdueCents: overdue.total_cents,
      overdueEarliest: overdue.earliest_date,
      firstNegativeDate: outcome.firstNegativeDate,
      nextBill: rows.find((row) => row.source?.kind === "bill") ?? null,
      nextDebtMinimum: rows.find((row) => row.source?.kind === "debt-minimum") ?? null,
      spendingNote,
      overage: categoryOverages(currentSpend.byCategory, targets.categories)[0] ?? null,
      safeSpendCents: actionableCents,
      reserveCents: outcome.reserveCents,
      overdraftPpm: outcome.overdraftPpm,
      runs: outcome.runs,
      ledgerMatches: transactionSumCents(state.transactions) === state.current_balance_cents,
    });
    homeForecast = {
      previewState: showGuidance && !savesPending && !privacy ? state : null,
      copy,
      warning: showGuidance ? warning : null,
      payDependent: !!outcome.incomeDependency,
      timingLimitCents: showGuidance ? outcome.timingLimitCents : undefined,
      diagnosticCents: showGuidance && !outcome.incomeDependency && outcome.caution !== "sparse"
        && warning && safeSpendCents === null ? outcome.safeSpendCents : null,
      planningMargin: planningMarginCents(outcome),
      nextPayday: rows.find((row) => row.source?.kind === "scheduled-income" && row.amount_cents > 0) ?? null,
      startingBalanceCents: outcome.startingBalanceCents,
      safeSpendCents,
      guidanceIssue,
      plannedLowCents: outcome.projectedLowCents,
      plannedLowDate: outcome.projectedLowDate,
      overdraftPpm: outcome.overdraftPpm,
      slice,
      rows,
      // The schedule notice already offers both non-destructive add actions.
      insights: !usingDemo && needsSchedule
        ? insights.filter(({ id }) => id !== "no-income" && id !== "no-bills")
        : insights,
      assumptionsChanged,
      horizonDays: assumptions.horizonDays,
      reserveCents: assumptions.reserveCents,
      quantileNum: assumptions.quantileNum,
      quantileDen: assumptions.quantileDen,
      runs: outcome.runs,
    };
  }

  return (
    <div className="workspace-frame">
      <a href="#content" className="skip-link" onClick={(event) => {
        event.preventDefault();
        document.getElementById("content")?.focus();
      }}>
        Skip to content
      </a>
      <Header
        theme={theme}
        onToggleTheme={() => chooseTheme(theme === "dark" ? "light" : "dark")}
        onSystemTheme={() => chooseTheme("system")}
        privacy={privacy}
        onTogglePrivacy={() => setPrivacy((active) => !active)}
        vaultId={currentVaultId}
        onOpenSync={() => { if (!privacy) openSync(); }}
        onResetDemo={handleResetDemo}
        onExportJson={!privacy && ledgerFreshness === "current" ? handleExportJson : undefined}
        onQuickAdd={!privacy && !usingDemo && ledgerFreshness === "current" && !savesPending ? () => navigate("money", {}) : undefined}
        transactionSearch={!privacy && ledgerFreshness === "current" ? { entries: state.transactions, open: searchActivity } : undefined}
        section={section}
        usingDemo={usingDemo}
        onNavigate={navigate}
        isSaving={savesPending}
      />
      <main id="content" tabIndex={-1} className="workspace-main space-y-4">
        <p className="sr-only" role="status" aria-live="polite">Showing the {SECTION_LABEL[section]} section.</p>
        {(section !== "home" || privacy) && (
          <div className="workspace-page-heading">
            <h1>{SECTION_LABEL[section]}</h1>
            <p>{SECTION_QUESTION[section]}</p>
          </div>
        )}
        {privacy && (
          <Notice title="Privacy mode is on">Financial details are hidden on this screen. Use the eye button to show them again.</Notice>
        )}
        <div hidden={privacy} className={privacy ? undefined : "space-y-3"}>
        {savingNotice}
        {saveWarning && <Notice tone="warning" title="Not saved">{saveWarning}</Notice>}
        {usingDemo && section !== "home" && (
          <section className="home-sample">
            <div>
              <h2 className="font-semibold">Sample data — not your finances</h2>
              <p className="text-sm text-muted">Edits here remain part of the sample household.</p>
            </div>
            <button type="button" disabled={savesPending} onClick={() => navigate("home", { setup: true })}
              className="inline-flex min-h-11 items-center rounded-lg bg-accent px-3 text-sm font-semibold text-on-accent disabled:opacity-50">
              Enter my own numbers
            </button>
          </section>
        )}
        {!assumptionsProblem && assumptionsWarning && <Notice tone="warning" title="Financial settings">{assumptionsWarning}</Notice>}
        {ledgerProblem}
        {settingsRecovery.status === "missing" && (
          <section className="space-y-3 rounded-2xl border border-warning bg-warning-soft p-4">
            <h2 className="text-lg font-semibold">Financial settings were not recovered</h2>
            <p className="text-sm" role="alert">{settingsRecovery.message}</p>
            <p className="text-sm text-muted">
              No spending recommendation or risk estimate is shown while the plan window and reserve are unknown.
              The current browser values are a {assumptions.horizonDays}-day window with a{" "}
              {formatMoney(assumptions.reserveCents)} reserve. They may not be the settings used with this ledger.
            </p>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={savesPending}
                onClick={() => void handleApplyAssumptions(assumptions, true)}
                className="inline-flex min-h-11 items-center rounded-lg bg-accent px-3 text-sm font-semibold text-on-accent"
              >
                Use the settings shown now
              </button>
              <button
                type="button"
                disabled={savesPending}
                onClick={() => navigate("advanced")}
                className="inline-flex min-h-11 items-center rounded-lg border border-line bg-surface px-3 text-sm font-semibold"
              >
                Review plan window and reserve
              </button>
              <button
                type="button"
                disabled={savesPending}
                onClick={openSync}
                className="inline-flex min-h-11 items-center rounded-lg border border-line bg-surface px-3 text-sm font-semibold"
              >
                Try another vault
              </button>
            </div>
          </section>
        )}
        {settingsRecovery.status === "applied" && (
          <Notice tone="info" title="Financial settings recovered">{settingsRecovery.message}</Notice>
        )}
        {settingsRecovery.status === "kept" && (
          <Notice tone="warning" title="Vault financial settings not used">{settingsRecovery.message}</Notice>
        )}
        {forecastProblem}
        {isForecastSection && guidanceIssue && (
          <Notice tone="warning" title="Not enough information to suggest spending">{guidanceIssue}</Notice>
        )}
        {(section === "home" || section === "bills" || isForecastSection) && windowNotice && (
          <Notice tone="info" title="A bill is outside the plan window">{windowNotice}</Notice>
        )}
        <React.Fragment key={ledgerViewGeneration}>
          {section === "home" && (
            <HomeView
              asOf={asOf}
              usingDemo={usingDemo}
              needsSchedule={needsSchedule}
              recentActivity={ledgerFreshness === "current" ? recentActivity : []}
              openStarter={openStarter}
              forecast={homeForecast}
              onNavigate={(next, amountCents) => navigate(next, amountCents ? { purchase: { amountCents, date: asOf } } : undefined)}
              onRecordPurchase={ledgerFreshness === "current"
                ? amountCents => navigate("money", amountCents ? { purchase: { amountCents, date: asOf } } : {})
                : undefined}
              saving={savesPending}
              initialReserveCents={assumptions.reserveCents}
              createOwn={async (nextState, reserveCents) => {
                if (!usingDemo) {
                  return { ok: false, error: "A ledger already exists here. Add new entries in Money or Bills without replacing it." };
                }
                if (assumptionsProblem || settingsRecoveryMissing) {
                  return { ok: false, error: "Review the saved financial settings before starting a plan." };
                }
                const saved = await handleUpdateState(nextState, { ...assumptions, reserveCents });
                recordDraftOutcome(HOME_ONBOARDING_DRAFT_KEY, !saved.ok);
                return saved;
              }}
            />
          )}
          {section === "home" && !usingDemo && forecast && (
            <SafetySetup current={assumptions} save={async next => {
              const error = await handleApplyAssumptions(next);
              setReserveSaveFailed(!!error);
              return error;
            }} busy={savesPending} />
          )}
          {section === "money" && undo?.after === state && ledgerFreshness === "current" && (
            <button type="button" className="min-h-11 rounded-lg border border-line bg-surface px-4 font-semibold"
              disabled={savesPending} onClick={() => {
                if (window.confirm("Undo the last Money change, including any linked schedule changes?")) {
                  void handleUpdateState({...undo.before, updated_at: new Date().toISOString()});
                }
              }}>Undo last Money change</button>
          )}
          {section === "money" && (
            <MoneyView
              transferLedgerRaw={!usingDemo && ledgerFreshness === "current" ? storedRaw : null}
              state={state}
              asOf={asOf}
              startingBalanceCents={forecast?.outcome.startingBalanceCents ?? cashDuringReview}
              onEdit={onEdit}
              onDiscardDraft={discardFailedDraft}
              saving={savesPending}
              purchaseToRecord={purchaseToRecord}
              activitySearch={activitySearch}
            />
          )}
          {section === "money" && !usingDemo && ledgerFreshness === "current" && (
            <ImportPanel onDiscardDraft={discardFailedDraft} state={state} asOf={asOf} saving={savesPending} onEdit={onEdit} />
          )}
          {section === "budget" && (
            <BudgetView
              current={currentSpend}
              previous={previousSpend}
              payments={state.payments}
              targets={targets}
              warning={targetWarning}
              onSave={saveTargets}
              onOpenMoney={() => navigate("money")}
              onOpenBills={() => navigate("bills")}
            />
          )}
          {section === "budget" && (
            <GoalCheck room={showGuidance && forecast ? planningMarginCents(forecast.outcome) : null} />
          )}
          {section === "bills" && (
            <fieldset disabled={savesPending} className="m-0 min-w-0 w-full border-0 p-0">
              <BillsView
                state={state}
                asOf={asOf}
                slice={forecast && slicePlan(forecast.rows, asOf, assumptions.horizonDays, forecast.outcome.startingBalanceCents)}
                horizonDays={assumptions.horizonDays}
                assumptions={assumptions}
                overdue={overdue}
                debtMinimums={debtMinimums}
                onEdit={onEdit}
                onDiscardDraft={discardFailedDraft}
              />
            </fieldset>
          )}
          {section === "plan" && (
            <PlanView
              initialPurchaseCents={purchaseToRecord?.amountCents}
              state={state}
              asOf={asOf}
              assumptions={assumptions}
              base={forecast?.outcome ?? null}
              showGuidance={showGuidance}
              onEdit={onEdit}
              onDiscardDraft={discardFailedDraft}
              saving={savesPending}
              onRecordPurchase={
                !usingDemo && ledgerFreshness === "current" ? (purchase) => navigate("money", { purchase }) : undefined
              }
            />
          )}
          {section === "plan" && (
            <DecisionFile onDraft={(dirty) => recordDraftOutcome("choices-file", dirty)}
              context={process.env.NEXT_PUBLIC_DECISION_PILOT === "study" && !usingDemo &&
                showGuidance && !savesPending && ledgerFreshness === "current"
                ? {state, asOf, reserve:assumptions.reserveCents} : null} />
          )}
          {section === "plan" && process.env.NEXT_PUBLIC_PLANNING_LAB === "demo" && usingDemo && showGuidance && !savesPending && (
            <PlanningLab key={`${state.updated_at}-${asOf}-${assumptions.reserveCents}`} state={state} asOf={asOf} reserve={assumptions.reserveCents} />
          )}
          {section === "future" && forecast && (
            <FutureView asOf={asOf} outcome={forecast.outcome} rows={forecast.rows} showGuidance={showGuidance} assumptionsChanged={assumptionsChanged} />
          )}
          {section === "advanced" && (
            <AdvancedView
              assumptions={assumptions}
              outcome={forecast?.outcome ?? null}
              asOf={asOf}
              showGuidance={showGuidance}
              onApply={handleApplyAssumptions}
              onDraftOutcome={(failed) => recordDraftOutcome(ADVANCED_SETTINGS_DRAFT_KEY, failed)}
              saving={savesPending}
            />
          )}
          {section === "advanced" && (
            <DataTools busy={savesPending || isSyncModalOpen} review={settingsRecoveryMissing} forget={()=>{
              setCurrentVaultId(undefined);
              setVaultGeneration(value=>value+1);
            }} />
          )}
          {section === "advanced" && usingDemo && process.env.NEXT_PUBLIC_BILLING_LAB === "demo" && <SubscriptionExercise />}
          <PilotTimer hasResult={section === "home" && !usingDemo && showGuidance && !!forecast && !forecast.outcome.caution && !forecast.outcome.incomeDependency && !savesPending && !saveWarning && !settingsRecoveryMissing && !privacy} />
        </React.Fragment>
        </div>
      </main>
      <footer className="workspace-footer">
        <p>MonteCarlo keeps this plan in your browser. Sync is optional. Forecasts are estimates, not guarantees.</p>
      </footer>
      <SyncModal key={vaultGeneration}
        isOpen={isSyncModalOpen}
        recoveryRequired={ledgerFreshness === "indeterminate"}
        onClose={() => setIsSyncModalOpen(false)}
        currentState={state}
        currentStoredRaw={storedRaw}
        onApplyState={handleApplyState}
        currentVaultId={currentVaultId}
        usingDemo={usingDemo}
        settingsProfile={ledgerFreshness === "current" ? portableSettings : null}
        settingsReviewRequired={settingsRecoveryMissing}
        hasSavedDecisionSettings={hasSavedDecisionSettings}
        onApplyRecoveredSettings={handleApplyRecoveredSettings}
        onSettingsRecovery={receiveSettingsRecovery}
        onVaultSelected={setCurrentVaultId}
      />
    </div>
  );
}
