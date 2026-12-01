"use client";

import { useEffect, useRef, useState } from "react";
import {
  ArrowDownUp,
  ArrowRight,
  CalendarDays,
  ChartNoAxesCombined,
  Cloud,
  Download,
  Eye,
  EyeOff,
  FlaskConical,
  House,
  Laptop,
  Menu,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  PieChart,
  Plus,
  RotateCcw,
  Search,
  Settings2,
  Sun,
  X,
} from "lucide-react";
import { SECTION_LABEL, SECTION_QUESTION, SECTIONS, type Section } from "@/lib/sections";
import type { TransactionItem } from "@/lib/types";
import { BrandMark } from "./BrandMark";

const sectionIcon = {
  home: House,
  money: ArrowDownUp,
  budget: PieChart,
  bills: CalendarDays,
  plan: FlaskConical,
  future: ChartNoAxesCombined,
  advanced: Settings2,
};

const navGroups = {
  Everyday: ["home", "money", "bills", "budget"],
  Planning: ["future", "plan", "advanced"],
} satisfies Record<string, Section[]>;

interface HeaderProps {
  theme: "light" | "dark";
  onToggleTheme: () => void;
  onSystemTheme: () => void;
  privacy: boolean;
  onTogglePrivacy: () => void;
  vaultId?: string;
  onOpenSync: () => void;
  onResetDemo: () => void;
  onExportJson?: () => void;
  onQuickAdd?: () => void;
  transactionSearch?: { entries: TransactionItem[]; open: (query: string) => void };
  section: Section;
  onNavigate: (section: Section) => void;
  usingDemo: boolean;
  isSaving?: boolean;
}

export function Header({
  theme,
  onToggleTheme,
  onSystemTheme,
  privacy,
  onTogglePrivacy,
  vaultId,
  onOpenSync,
  onResetDemo,
  onExportJson,
  onQuickAdd,
  transactionSearch,
  section,
  onNavigate,
  usingDemo,
  isSaving = false,
}: HeaderProps) {
  const [collapsed, setCollapsed] = useState(false);
  const [query, setQuery] = useState("");
  const [menuOpen, setMenuOpen] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const mobileMenuDialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const results = useRef<HTMLUListElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const menuOpener = useRef<HTMLElement | null>(null);
  const searchButton = useRef<HTMLButtonElement>(null);
  const menuButton = useRef<HTMLButtonElement>(null);
  const themeLabel = theme === "dark" ? "Use light theme" : "Use dark theme";

  function isVisibleControl(element: HTMLElement | null | undefined): element is HTMLElement {
    return (
      element instanceof HTMLElement &&
      element.isConnected &&
      element !== document.body &&
      element.getClientRects().length > 0 &&
      window.getComputedStyle(element).visibility !== "hidden"
    );
  }

  function restoreVisibleFocus(preferred: HTMLElement | null | undefined, fallback?: HTMLElement | null) {
    if (isVisibleControl(preferred)) {
      preferred.focus();
      return;
    }
    if (isVisibleControl(fallback)) {
      fallback.focus();
      return;
    }
    if (isVisibleControl(searchButton.current)) {
      searchButton.current.focus();
      return;
    }
    document.getElementById("content")?.focus();
  }

  function closePalette() {
    dialog.current?.close();
    restoreVisibleFocus(opener.current, searchButton.current);
  }

  function openMobileMenu(trigger?: HTMLElement | null) {
    const element = mobileMenuDialog.current;
    if (!element || element.open) return;
    menuOpener.current = trigger ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    setMenuOpen(true);
    element.showModal();
  }

  function closeMobileMenu(restore = true) {
    mobileMenuDialog.current?.close();
    setMenuOpen(false);
    if (restore) {
      restoreVisibleFocus(menuOpener.current, menuButton.current);
    }
  }

  useEffect(() => {
    try {
      setCollapsed(window.localStorage.getItem("mc-sidebar") === "collapsed");
    } catch {
      // Navigation works with the default layout when preferences cannot be read.
    }
  }, []);

  function toggleSidebar() {
    const next = !collapsed;
    setCollapsed(next);
    try {
      window.localStorage.setItem("mc-sidebar", next ? "collapsed" : "expanded");
    } catch {
      // The current view can still change without a stored preference.
    }
  }

  function openPalette() {
    const element = dialog.current;
    if (!element || element.open) return;
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setQuery("");
    element.showModal();
    input.current?.focus();
  }

  useEffect(() => {
    function onShortcut(event: KeyboardEvent) {
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.key.toLowerCase() !== "k") return;
      // Do not stack a command menu on top of financial or recovery dialogs.
      if (!dialog.current?.open && document.querySelector("dialog[open], [role=dialog][aria-modal=true]")) return;
      event.preventDefault();
      if (!dialog.current?.open) openPalette();
    }
    window.addEventListener("keydown", onShortcut);
    return () => window.removeEventListener("keydown", onShortcut);
  }, []);

  const needle = query.trim().toLowerCase();
  const hasMatchingActivity = Boolean(
    transactionSearch &&
      needle.length >= 2 &&
      transactionSearch.entries.some(
        ({ category, description }) =>
          category?.toLowerCase().includes(needle) || description?.toLowerCase().includes(needle),
      ),
  );
  const commands = [
    ...SECTIONS.map((item) => ({
      label: SECTION_LABEL[item],
      hint: SECTION_QUESTION[item],
      icon: sectionIcon[item],
      run: () => onNavigate(item),
      disabled: isSaving,
    })),
    {
      label: "Record a purchase",
      hint: "Add a real transaction in Money",
      icon: Plus,
      run: onQuickAdd,
      disabled: !onQuickAdd,
    },
    {
      label: "Cloud Vault",
      hint: "Sync and recovery",
      icon: Cloud,
      run: onOpenSync,
      disabled: isSaving || privacy,
    },
    {
      label: "Export",
      hint: "Download your ledger JSON",
      icon: Download,
      run: onExportJson,
      disabled: !onExportJson,
    },
    {
      label: "Use sample",
      hint: "Replace this workspace after confirmation",
      icon: RotateCcw,
      run: onResetDemo,
      disabled: isSaving || privacy,
    },
    {
      label: privacy ? "Reveal finances" : "Hide finances",
      hint: "Privacy mode",
      icon: privacy ? Eye : EyeOff,
      run: onTogglePrivacy,
      disabled: false,
    },
    {
      label: themeLabel,
      hint: "Appearance",
      icon: theme === "dark" ? Sun : Moon,
      run: onToggleTheme,
      disabled: false,
    },
    {
      label: "Use system theme",
      hint: "Follow your device appearance",
      icon: Laptop,
      run: onSystemTheme,
      disabled: false,
    },
  ].filter(({ label, hint }) => `${label} ${hint}`.toLowerCase().includes(needle));

  if (hasMatchingActivity && transactionSearch) {
    commands.push({
      label: "Search recorded activity",
      hint: `Find “${query.trim()}” in Money`,
      icon: Search,
      run: () => transactionSearch.open(query.trim()),
      disabled: isSaving,
    });
  }

  function selectCommand(command: (typeof commands)[number]) {
    if (command.disabled || !command.run) return;
    closePalette();
    command.run();
  }

  function sectionButton(item: Section, onAfter?: () => void) {
    const Icon = sectionIcon[item];
    return (
      <button
        key={item}
        type="button"
        className="workspace-nav-item"
        aria-current={item === section ? "page" : undefined}
        disabled={isSaving}
        onClick={() => {
          onAfter?.();
          onNavigate(item);
        }}
        title={SECTION_LABEL[item]}
      >
        <Icon size={18} aria-hidden="true" />
        <span>{SECTION_LABEL[item]}</span>
      </button>
    );
  }

  return (
    <>
      <aside className="workspace-rail" data-collapsed={collapsed} aria-label="Workspace">
        <div className="workspace-rail-heading">
          <div className="workspace-brand">
            <BrandMark size={41} className="shrink-0" />
            <span className="workspace-brand-name">
              MonteCarlo<small>Personal ledger</small>
            </span>
          </div>
          <button
            type="button"
            className="workspace-collapse"
            aria-pressed={collapsed}
            onClick={toggleSidebar}
            title={collapsed ? "Expand sidebar" : "Collapse sidebar"}
          >
            {collapsed ? <PanelLeftOpen size={17} aria-hidden="true" /> : <PanelLeftClose size={17} aria-hidden="true" />}
            <span className="sr-only">Compact sidebar</span>
          </button>
        </div>
        <nav aria-label="Workspace sections" className="workspace-rail-nav">
          {Object.entries(navGroups).map(([label, items]) => (
            <div key={label} className="workspace-nav-group">
              <p className="workspace-nav-caption">{label}</p>
              {items.map((item) => sectionButton(item))}
            </div>
          ))}
        </nav>
        <div className="workspace-rail-footer">
          <span className="workspace-status-dot" aria-hidden="true" />
          <span>{usingDemo ? "Sample workspace" : "Browser ledger"}</span>
        </div>
      </aside>

      <header className="workspace-toolbar" aria-busy={isSaving || undefined}>
        <div className="workspace-location">
          <BrandMark size={34} className="workspace-mobile-brand shrink-0" />
          <span className="workspace-mobile-name">MonteCarlo</span>
          <span className="workspace-breadcrumb">
            Workspace <span aria-hidden="true">/</span> <strong>{SECTION_LABEL[section]}</strong>
          </span>
        </div>
        <div className="workspace-tools">
          <button
            ref={searchButton}
            type="button"
            onClick={openPalette}
            className="workspace-tool workspace-search"
            aria-label="Search and commands"
            aria-keyshortcuts="Control+K Meta+K"
          >
            <Search size={16} aria-hidden="true" />
            <span>Search</span>
            <kbd className="workspace-kbd" aria-hidden="true">⌘ K</kbd>
          </button>
          <button
            type="button"
            onClick={onTogglePrivacy}
            className="workspace-tool workspace-icon-tool"
            aria-label="Privacy mode"
            aria-pressed={privacy}
            title="Privacy mode"
          >
            {privacy ? <EyeOff size={17} aria-hidden="true" /> : <Eye size={17} aria-hidden="true" />}
          </button>
          <button
            type="button"
            onClick={onToggleTheme}
            className="workspace-tool workspace-icon-tool workspace-desktop-tool"
            aria-label={themeLabel}
            title={themeLabel}
          >
            {theme === "dark" ? <Sun size={17} aria-hidden="true" /> : <Moon size={17} aria-hidden="true" />}
          </button>
          <button
            type="button"
            onClick={onOpenSync}
            className="workspace-tool workspace-vault workspace-desktop-tool"
            aria-disabled={isSaving || privacy || undefined}
            aria-label={!privacy && vaultId ? `Cloud Vault ${vaultId}` : "Cloud Vault"}
            title="Cloud Vault"
          >
            <Cloud size={17} aria-hidden="true" />
            <span className="workspace-vault-label">Cloud Vault</span>
          </button>
          <div className="workspace-maintenance">
            {onExportJson && (
              <button type="button" className="workspace-tool" onClick={onExportJson}>
                <Download size={15} aria-hidden="true" /> Export
              </button>
            )}
            <button
              type="button"
              className="workspace-tool workspace-sample-btn"
              disabled={isSaving || privacy}
              onClick={onResetDemo}
            >
              Use sample
            </button>
          </div>
          <button
            ref={menuButton}
            type="button"
            onClick={(e) => openMobileMenu(e.currentTarget)}
            className="workspace-tool workspace-icon-tool workspace-mobile-menu-btn"
            aria-label="Workspace menu"
            aria-expanded={menuOpen}
            aria-haspopup="dialog"
          >
            <Menu size={18} aria-hidden="true" />
          </button>
        </div>
      </header>

      <nav className="workspace-mobile-nav" aria-label="Primary sections">
        {(["home", "money"] as const).map((item) => sectionButton(item))}
        <button
          type="button"
          className="workspace-quick-add"
          aria-label={onQuickAdd ? "Add a purchase" : "Menu and commands"}
          aria-expanded={!onQuickAdd ? menuOpen : undefined}
          aria-haspopup={!onQuickAdd ? "dialog" : undefined}
          onClick={(e) => (onQuickAdd ? onQuickAdd() : openMobileMenu(e.currentTarget))}
        >
          {onQuickAdd ? <Plus size={22} aria-hidden="true" /> : <Menu size={20} aria-hidden="true" />}
          <span>{onQuickAdd ? "Add" : "Menu"}</span>
        </button>
        {(["bills", "future"] as const).map((item) => sectionButton(item))}
      </nav>

      <dialog
        ref={mobileMenuDialog}
        className="workspace-sheet-backdrop"
        aria-labelledby="workspace-mobile-menu-title"
        onCancel={(event) => {
          event.preventDefault();
          closeMobileMenu(true);
        }}
        onClick={(event) => {
          if (event.target === event.currentTarget) closeMobileMenu(true);
        }}
        onClose={() => setMenuOpen(false)}
      >
        <div className="p-4">
          <div className="flex items-center justify-between border-b border-line pb-3">
            <div className="flex items-center gap-2.5">
              <BrandMark size={30} />
              <div>
                <h2 id="workspace-mobile-menu-title" className="text-base font-semibold text-ink">
                  Workspace menu
                </h2>
                <p className="text-xs text-muted">{usingDemo ? "Sample workspace" : "Browser ledger"}</p>
              </div>
            </div>
            <button
              type="button"
              className="workspace-tool workspace-icon-tool"
              aria-label="Close workspace menu"
              onClick={() => closeMobileMenu()}
            >
              <X size={18} aria-hidden="true" />
            </button>
          </div>

          <div className="mt-4 space-y-4">
            <div>
              <p className="mb-2 px-1 text-xs font-semibold uppercase tracking-[0.14em] text-muted">Planning &amp; tools</p>
              <div className="grid grid-cols-1 gap-1.5">
                {(["budget", "plan", "advanced"] as const).map((item) =>
                  sectionButton(item, () => closeMobileMenu(true)),
                )}
              </div>
            </div>

            <div className="border-t border-line pt-3">
              <p className="mb-2 px-1 text-xs font-semibold uppercase tracking-[0.14em] text-muted">Utilities</p>
              <div className="grid grid-cols-1 gap-1.5">
                <button
                  type="button"
                  className="workspace-nav-item"
                  aria-disabled={isSaving || privacy || undefined}
                  aria-label={!privacy && vaultId ? `Cloud Vault ${vaultId}` : "Cloud Vault"}
                  title="Cloud Vault"
                  onClick={() => {
                    if (isSaving || privacy) return;
                    closeMobileMenu(true);
                    onOpenSync();
                  }}
                >
                  <Cloud size={18} aria-hidden="true" />
                  <span>Cloud Vault</span>
                </button>
                <button
                  type="button"
                  className="workspace-nav-item"
                  onClick={() => {
                    onToggleTheme();
                    closeMobileMenu();
                  }}
                >
                  {theme === "dark" ? <Sun size={18} aria-hidden="true" /> : <Moon size={18} aria-hidden="true" />}
                  <span>{themeLabel}</span>
                </button>
                <button
                  type="button"
                  className="workspace-nav-item"
                  onClick={() => {
                    onSystemTheme();
                    closeMobileMenu();
                  }}
                >
                  <Laptop size={18} aria-hidden="true" />
                  <span>Use system theme</span>
                </button>
                {onExportJson && (
                  <button
                    type="button"
                    className="workspace-nav-item"
                    onClick={() => {
                      closeMobileMenu(true);
                      onExportJson();
                    }}
                  >
                    <Download size={18} aria-hidden="true" />
                    <span>Export ledger JSON</span>
                  </button>
                )}
                <button
                  type="button"
                  className="workspace-nav-item"
                  disabled={isSaving || privacy}
                  onClick={() => {
                    closeMobileMenu(true);
                    onResetDemo();
                  }}
                >
                  <RotateCcw size={18} aria-hidden="true" />
                  <span>Use sample</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      </dialog>

      <dialog
        ref={dialog}
        className="workspace-command"
        aria-labelledby="workspace-command-title"
        onCancel={(event) => {
          event.preventDefault();
          closePalette();
        }}
        onClick={(event) => {
          if (event.target === event.currentTarget) closePalette();
        }}
        onClose={() => {
          if ((!opener.current || !opener.current.isConnected) && document.activeElement === document.body) {
            restoreVisibleFocus(searchButton.current);
          }
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            closePalette();
            return;
          }
          if (!["ArrowDown", "ArrowUp"].includes(event.key)) return;
          const buttons = [...(results.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? [])];
          if (buttons.length === 0) return;
          event.preventDefault();
          const index = buttons.findIndex((button) => button === document.activeElement);
          const next =
            event.key === "ArrowDown"
              ? (index + 1) % buttons.length
              : index <= 0
                ? buttons.length - 1
                : index - 1;
          buttons[next].focus();
        }}
      >
        <div className="workspace-command-body">
          <div className="workspace-command-title">
            <h2 id="workspace-command-title">Search and commands</h2>
            <button
              type="button"
              className="workspace-tool workspace-icon-tool"
              aria-label="Close commands"
              onClick={closePalette}
            >
              <X size={18} aria-hidden="true" />
            </button>
          </div>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              const first = commands.find((command) => !command.disabled);
              if (first) selectCommand(first);
            }}
          >
            <label className="sr-only" htmlFor="workspace-query">
              Find a section, action, or transaction
            </label>
            <input
              ref={input}
              id="workspace-query"
              className="workspace-command-input"
              type="search"
              value={query}
              placeholder="Find a section, action, or transaction…"
              onChange={(event) => setQuery(event.target.value)}
            />
          </form>
          <ul className="workspace-command-results" ref={results}>
            {commands.map((command) => (
              <li key={command.label}>
                <button type="button" disabled={command.disabled} onClick={() => selectCommand(command)}>
                  <command.icon size={18} aria-hidden="true" />
                  <span>
                    <strong>{command.label}</strong>
                    <small>{command.hint}</small>
                  </span>
                  <ArrowRight size={15} aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
          {commands.length === 0 && (
            <p className="p-4 text-sm text-muted" role="status">
              No matching sections or actions.
            </p>
          )}
        </div>
      </dialog>
    </>
  );
}
