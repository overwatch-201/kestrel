"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  ChevronDown,
  Loader2,
  Plus,
  RefreshCw,
  Route,
  Search,
  Star,
  Zap,
} from "lucide-react";
import {
  formatContextWindow,
  type GroqLiveModel,
  type ModelProviderKind,
} from "@/lib/models";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";

type Section = "favorites" | ModelProviderKind;
type Filter = "all" | "open" | "free";

const FAVORITES_KEY = "kestrel_favorite_models_v1";

export const PROVIDER_META: Record<
  ModelProviderKind,
  { label: string; Icon: typeof Zap; tint: string }
> = {
  groq: { label: "Groq", Icon: Zap, tint: "text-primary" },
  openrouter: { label: "OpenRouter", Icon: Route, tint: "text-verified" },
};

const FILTERS: { id: Filter; label: string; hint: string }[] = [
  { id: "all", label: "All models", hint: "Everything on your keys" },
  { id: "open", label: "No restrictions", hint: "Hide strict-policy weights" },
  { id: "free", label: "Free only", hint: "$0 endpoints" },
];

/** "Prime Intellect: INTELLECT-4" -> "INTELLECT-4" for the compact trigger. */
export function shortModelName(name: string): string {
  const idx = name.indexOf(": ");
  return idx > 0 ? name.slice(idx + 2) : name;
}

function restrictionDot(level: GroqLiveModel["restrictionLevel"]) {
  if (level === "unrestricted") return "bg-verified";
  if (level === "open") return "bg-primary";
  return "bg-muted-foreground/50";
}

function loadFavorites(): string[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(FAVORITES_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((x) => typeof x === "string") : [];
  } catch {
    return [];
  }
}

interface ModelPickerProps {
  models: GroqLiveModel[];
  currentModel: GroqLiveModel | null;
  providerHasKey: Record<ModelProviderKind, boolean>;
  isLoading: boolean;
  onSelect: (id: string) => void;
  onRefresh: () => void;
  onAddKey: () => void;
}

export function ModelPicker({
  models,
  currentModel,
  providerHasKey,
  isLoading,
  onSelect,
  onRefresh,
  onAddKey,
}: ModelPickerProps) {
  const [open, setOpen] = useState(false);
  const [section, setSection] = useState<Section>("groq");
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");
  const [favorites, setFavorites] = useState<string[]>([]);
  const [highlight, setHighlight] = useState(0);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => setFavorites(loadFavorites()), []);

  function handleOpenChange(next: boolean) {
    setOpen(next);
    if (next) {
      setQuery("");
      setHighlight(0);
      setSection(
        currentModel?.provider ?? (providerHasKey.groq ? "groq" : "openrouter")
      );
    }
  }

  function toggleFavorite(id: string) {
    setFavorites((prev) => {
      const next = prev.includes(id)
        ? prev.filter((x) => x !== id)
        : [...prev, id];
      window.localStorage.setItem(FAVORITES_KEY, JSON.stringify(next));
      return next;
    });
  }

  const counts = useMemo(() => {
    const c: Record<ModelProviderKind, number> = { groq: 0, openrouter: 0 };
    for (const m of models) c[m.provider] += 1;
    return c;
  }, [models]);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    // Search spans every provider, like a command palette
    let list = q
      ? models.filter((m) =>
          `${m.name} ${m.rawModelId} ${m.ownedBy}`.toLowerCase().includes(q)
        )
      : section === "favorites"
      ? models.filter((m) => favorites.includes(m.id))
      : models.filter((m) => m.provider === section);
    if (filter === "open") list = list.filter((m) => m.restrictionLevel !== "strict");
    if (filter === "free") list = list.filter((m) => m.isFree);
    return list;
  }, [models, section, favorites, filter, query]);

  useEffect(() => setHighlight(0), [section, filter, query]);

  useEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>(
      `[data-index="${highlight}"]`
    );
    el?.scrollIntoView({ block: "nearest" });
  }, [highlight]);

  function choose(id: string) {
    onSelect(id);
    setOpen(false);
  }

  function onSearchKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setHighlight((h) => Math.min(h + 1, Math.max(visible.length - 1, 0)));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setHighlight((h) => Math.max(h - 1, 0));
    } else if (e.key === "Enter") {
      e.preventDefault();
      const m = visible[highlight];
      if (m) choose(m.id);
    }
  }

  const missingKey =
    !query.trim() && section !== "favorites" && !providerHasKey[section];

  const TriggerIcon = currentModel
    ? PROVIDER_META[currentModel.provider].Icon
    : Zap;

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={
            currentModel
              ? `Model: ${PROVIDER_META[currentModel.provider].label} ${currentModel.name}. Change model`
              : "Choose model"
          }
          className="inline-flex h-8 min-w-0 max-w-[11rem] @[30rem]:max-w-[14rem] items-center gap-1.5 rounded-full px-2.5 text-xs font-medium text-foreground hover:bg-accent transition-colors duration-150 cursor-pointer"
        >
          {isLoading && models.length === 0 ? (
            <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-muted-foreground" />
          ) : (
            <TriggerIcon
              className={cn(
                "h-3.5 w-3.5 shrink-0",
                currentModel
                  ? PROVIDER_META[currentModel.provider].tint
                  : "text-muted-foreground"
              )}
            />
          )}
          <span className="truncate">
            {currentModel
              ? shortModelName(currentModel.name)
              : isLoading
              ? "Loading…"
              : "Choose model"}
          </span>
          <ChevronDown className="h-3 w-3 shrink-0 text-muted-foreground" />
        </button>
      </PopoverTrigger>

      <PopoverContent
        side="top"
        align="end"
        sideOffset={10}
        collisionPadding={12}
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          searchRef.current?.focus();
        }}
        className="@container w-[min(36rem,calc(100vw-1.5rem))] overflow-hidden p-0"
      >
        <div className="flex h-[min(24rem,60vh)]">
          {/* Provider rail */}
          <nav
            aria-label="Providers"
            className="flex w-12 shrink-0 flex-col items-center gap-1 border-r border-border py-2"
          >
            <RailButton
              active={section === "favorites" && !query}
              label="Favorites"
              onClick={() => setSection("favorites")}
            >
              <Star className="h-4 w-4" />
            </RailButton>
            <div className="my-1 h-px w-6 bg-border" />
            {(["groq", "openrouter"] as const).map((prov) => {
              const { Icon, label, tint } = PROVIDER_META[prov];
              return (
                <RailButton
                  key={prov}
                  active={section === prov && !query}
                  label={
                    providerHasKey[prov]
                      ? `${label} · ${counts[prov]} models`
                      : `${label} · no key`
                  }
                  onClick={() => setSection(prov)}
                  dimmed={!providerHasKey[prov]}
                >
                  <Icon className={cn("h-4 w-4", tint)} />
                </RailButton>
              );
            })}
            <div className="flex-1" />
            <RailButton
              label="Add or edit API keys"
              onClick={() => {
                setOpen(false);
                onAddKey();
              }}
            >
              <Plus className="h-4 w-4" />
            </RailButton>
          </nav>

          {/* Search + list */}
          <div className="flex min-w-0 flex-1 flex-col">
            <div className="flex items-center gap-2 border-b border-border px-3 py-2.5">
              <Search className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
              <input
                ref={searchRef}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={onSearchKeyDown}
                placeholder="Search models…"
                aria-label="Search models"
                className="min-w-0 flex-1 bg-transparent text-[13px] text-foreground placeholder:text-muted-foreground focus:outline-none"
              />
            </div>

            {/* Compact filter chips when the popover is narrow (side panel) */}
            <div className="flex gap-1 border-b border-border px-2 py-1.5 @[30rem]:hidden">
              {FILTERS.map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setFilter(f.id)}
                  className={cn(
                    "rounded-md px-2 py-0.5 text-[11px] font-medium cursor-pointer",
                    filter === f.id
                      ? "bg-accent text-foreground"
                      : "text-muted-foreground hover:text-foreground"
                  )}
                >
                  {f.label.replace(" models", "")}
                </button>
              ))}
            </div>

            <div
              ref={listRef}
              role="listbox"
              aria-label="Models"
              className="flex-1 overflow-y-auto p-1.5"
            >
              {missingKey ? (
                <div className="space-y-2.5 px-2.5 py-3">
                  <p className="text-xs text-muted-foreground">
                    Add a {PROVIDER_META[section as ModelProviderKind].label} key
                    to use its models next to your other provider.
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      setOpen(false);
                      onAddKey();
                    }}
                    className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-border px-2.5 text-xs font-medium text-foreground hover:bg-accent cursor-pointer"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Add {PROVIDER_META[section as ModelProviderKind].label} key
                  </button>
                </div>
              ) : visible.length === 0 ? (
                <p className="px-2.5 py-3 text-xs text-muted-foreground">
                  {query
                    ? "No models match your search."
                    : section === "favorites"
                    ? "Star a model to pin it here."
                    : counts[section] === 0
                    ? "Couldn't load models for this key. Try refresh."
                    : "No models match this filter."}
                </p>
              ) : (
                visible.map((m, i) => {
                  const selected = m.id === currentModel?.id;
                  const fav = favorites.includes(m.id);
                  const ctx = formatContextWindow(m.contextWindow);
                  const ProvIcon = PROVIDER_META[m.provider].Icon;
                  return (
                    <div
                      key={m.id}
                      role="option"
                      aria-selected={selected}
                      data-index={i}
                      onMouseEnter={() => setHighlight(i)}
                      onClick={() => choose(m.id)}
                      className={cn(
                        "group flex cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-2",
                        i === highlight ? "bg-accent" : ""
                      )}
                    >
                      <ProvIcon
                        className={cn(
                          "h-3.5 w-3.5 shrink-0",
                          PROVIDER_META[m.provider].tint
                        )}
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate text-[13px] text-foreground">
                            {m.name}
                          </span>
                          {selected && (
                            <Check className="h-3.5 w-3.5 shrink-0 text-primary" />
                          )}
                        </div>
                        <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                          <span
                            className={cn(
                              "h-1.5 w-1.5 shrink-0 rounded-full",
                              restrictionDot(m.restrictionLevel)
                            )}
                          />
                          <span className="truncate">
                            {m.policyLabel}
                            {ctx ? ` · ${ctx}` : ""}
                            {!m.supportsTools ? " · no tools" : ""}
                          </span>
                        </div>
                      </div>
                      <button
                        type="button"
                        aria-label={fav ? "Unstar model" : "Star model"}
                        onClick={(e) => {
                          e.stopPropagation();
                          toggleFavorite(m.id);
                        }}
                        className={cn(
                          "shrink-0 rounded p-1 transition-opacity cursor-pointer",
                          fav
                            ? "text-primary opacity-100"
                            : "text-muted-foreground opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
                        )}
                      >
                        <Star
                          className={cn("h-3.5 w-3.5", fav && "fill-current")}
                        />
                      </button>
                    </div>
                  );
                })
              )}
            </div>

            <button
              type="button"
              onClick={onRefresh}
              className="flex items-center gap-2 border-t border-border px-3 py-2 text-[11px] text-muted-foreground hover:text-foreground cursor-pointer"
            >
              <RefreshCw
                className={cn("h-3 w-3", isLoading && "animate-spin")}
              />
              Refresh models from your keys
            </button>
          </div>

          {/* Filter column (wide popover only) */}
          <div className="hidden w-40 shrink-0 flex-col border-l border-border @[30rem]:flex">
            <p className="border-b border-border px-3 py-3 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
              Filter
            </p>
            <div className="p-1.5">
              {FILTERS.map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setFilter(f.id)}
                  className={cn(
                    "flex w-full items-start justify-between gap-2 rounded-lg px-2.5 py-2 text-left cursor-pointer hover:bg-accent",
                    filter === f.id && "bg-accent/60"
                  )}
                >
                  <span>
                    <span className="block text-[13px] text-foreground">
                      {f.label}
                    </span>
                    <span className="block text-[11px] text-muted-foreground">
                      {f.hint}
                    </span>
                  </span>
                  {filter === f.id && (
                    <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" />
                  )}
                </button>
              ))}
            </div>
            <div className="mt-auto space-y-1.5 border-t border-border px-3 py-2.5 text-[11px] text-muted-foreground">
              <Legend dot="bg-verified" label="Unrestricted" />
              <Legend dot="bg-primary" label="Unmoderated" />
              <Legend dot="bg-muted-foreground/50" label="Strict policy" />
            </div>
          </div>
        </div>
      </PopoverContent>
    </Popover>
  );
}

function RailButton({
  active,
  dimmed,
  label,
  onClick,
  children,
}: {
  active?: boolean;
  dimmed?: boolean;
  label: string;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      aria-pressed={active}
      title={label}
      className={cn(
        "relative flex h-9 w-9 items-center justify-center rounded-lg transition-colors cursor-pointer",
        active
          ? "bg-accent text-foreground"
          : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
        dimmed && !active && "opacity-50"
      )}
    >
      {children}
      {active && (
        <span className="absolute -right-[7px] top-2 bottom-2 w-0.5 rounded-full bg-primary" />
      )}
    </button>
  );
}

function Legend({ dot, label }: { dot: string; label: string }) {
  return (
    <div className="flex items-center gap-1.5">
      <span className={cn("h-1.5 w-1.5 rounded-full", dot)} />
      {label}
    </div>
  );
}
