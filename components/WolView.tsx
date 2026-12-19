import {
  Copy,
  Edit2,
  LayoutGrid,
  List as ListIcon,
  Loader2,
  Pencil,
  Plus,
  Power,
  Send,
  Settings2,
  Trash2,
  X,
  Zap,
} from "lucide-react";
import React, { useCallback, useMemo, useState } from "react";
import { useI18n } from "../application/i18n/I18nProvider";
import { useStoredViewMode } from "../application/state/useStoredViewMode";
import {
  sendQuickWakePacket,
  wakeAndConnectHost,
  wakeHost,
} from "../application/wol/wakeHostAction";
import type { Host, HostWolConfig } from "../domain/models";
import {
  clampWolWaitTimeoutSeconds,
  DEFAULT_WOL_BROADCAST_ADDRESS,
  DEFAULT_WOL_PORT,
  DEFAULT_WOL_WAIT_FOR_PORT,
  DEFAULT_WOL_WAIT_TIMEOUT_SECONDS,
  filterWolHosts,
  formatWolTargetSummary,
  getHostsWithoutWol,
  isValidWolPort,
  MAX_WOL_WAIT_TIMEOUT_SECONDS,
  MIN_WOL_WAIT_TIMEOUT_SECONDS,
  normalizeMacAddress,
  normalizeWolConfig,
  resolveHostWakeTargetPort,
} from "../domain/wol";
import { STORAGE_KEY_VAULT_WOL_VIEW_MODE } from "../infrastructure/config/storageKeys";
import { cn } from "../lib/utils";
import { DistroAvatar } from "./DistroAvatar";
import {
  AsidePanel,
  AsidePanelContent,
  AsidePanelFooter,
} from "./ui/aside-panel";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "./ui/context-menu";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "./ui/dialog";
import { Input } from "./ui/input";
import { Label } from "./ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "./ui/select";
import { Switch } from "./ui/switch";
import { toast } from "./ui/toast";
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip";
import {
  VaultHeaderSearch,
  VaultPageHeader,
  vaultHeaderIconButtonClass,
  vaultHeaderSecondaryButtonClass,
  vaultSectionTitleClass,
} from "./vault/VaultPageHeader";

export interface WolViewProps {
  hosts: Host[];
  onConnect: (host: Host) => void;
  onEditHost: (host: Host) => void;
  onUpdateHosts: (hosts: Host[] | ((prev: Host[]) => Host[])) => void;
}

type WolEditorMode = "existing" | "new" | "edit";

interface WolEditorDraft {
  mode: WolEditorMode;
  hostId: string;
  label: string;
  hostname: string;
  mac: string;
  broadcastAddress: string;
  portText: string;
  waitForPort: boolean;
  waitTimeoutText: string;
}

const createAddDraft = (availableHosts: readonly Host[]): WolEditorDraft => ({
  mode: availableHosts.length > 0 ? "existing" : "new",
  hostId: availableHosts[0]?.id ?? "",
  label: "",
  hostname: "",
  mac: "",
  broadcastAddress: DEFAULT_WOL_BROADCAST_ADDRESS,
  portText: String(DEFAULT_WOL_PORT),
  waitForPort: DEFAULT_WOL_WAIT_FOR_PORT,
  waitTimeoutText: String(DEFAULT_WOL_WAIT_TIMEOUT_SECONDS),
});

const createEditDraft = (host: Host): WolEditorDraft => {
  const wol = normalizeWolConfig(host.wol);
  return {
    mode: "edit",
    hostId: host.id,
    label: host.label || "",
    hostname: host.hostname || "",
    mac: wol?.mac ?? "",
    broadcastAddress: wol?.broadcastAddress ?? DEFAULT_WOL_BROADCAST_ADDRESS,
    portText: String(wol?.port ?? DEFAULT_WOL_PORT),
    waitForPort: wol?.waitForPort ?? DEFAULT_WOL_WAIT_FOR_PORT,
    waitTimeoutText: String(wol?.waitTimeoutSeconds ?? DEFAULT_WOL_WAIT_TIMEOUT_SECONDS),
  };
};

const WolView: React.FC<WolViewProps> = ({
  hosts,
  onConnect,
  onEditHost,
  onUpdateHosts,
}) => {
  const { t } = useI18n();
  const [search, setSearch] = useState("");
  const [viewMode, setViewMode] = useStoredViewMode(
    STORAGE_KEY_VAULT_WOL_VIEW_MODE,
    "grid",
  );
  const effectiveViewMode = viewMode === "list" ? "list" : "grid";
  const [wakingHostIds, setWakingHostIds] = useState<ReadonlySet<string>>(() => new Set());

  // Inline AsidePanel editor state
  const [draft, setDraft] = useState<WolEditorDraft | null>(null);
  const [draftError, setDraftError] = useState<string | null>(null);

  // Quick Wake dialog state
  const [isQuickWakeOpen, setIsQuickWakeOpen] = useState(false);
  const [quickMac, setQuickMac] = useState("");
  const [quickBroadcast, setQuickBroadcast] = useState(DEFAULT_WOL_BROADCAST_ADDRESS);
  const [quickPortText, setQuickPortText] = useState(String(DEFAULT_WOL_PORT));
  const [quickError, setQuickError] = useState<string | null>(null);
  const [isQuickSending, setIsQuickSending] = useState(false);

  const allWolHosts = useMemo(() => filterWolHosts(hosts, ""), [hosts]);
  const filteredHosts = useMemo(() => filterWolHosts(hosts, search), [hosts, search]);
  const hostsWithoutWol = useMemo(() => getHostsWithoutWol(hosts), [hosts]);

  const markWaking = useCallback((hostId: string, active: boolean) => {
    setWakingHostIds((prev) => {
      const next = new Set(prev);
      if (active) {
        next.add(hostId);
      } else {
        next.delete(hostId);
      }
      return next;
    });
  }, []);

  const handleWake = useCallback(
    async (host: Host) => {
      markWaking(host.id, true);
      try {
        await wakeHost(host, t);
      } finally {
        markWaking(host.id, false);
      }
    },
    [markWaking, t],
  );

  const handleWakeAndConnect = useCallback(
    async (host: Host) => {
      markWaking(host.id, true);
      try {
        await wakeAndConnectHost(host, onConnect, t);
      } finally {
        markWaking(host.id, false);
      }
    },
    [markWaking, onConnect, t],
  );

  const handleCopyMac = useCallback(
    async (mac: string) => {
      try {
        await navigator.clipboard.writeText(mac);
        toast.success(t("vault.wol.macCopied", { mac }));
      } catch {
        toast.error(t("common.error"));
      }
    },
    [t],
  );

  const handleRemoveWol = useCallback(
    (host: Host) => {
      const label = host.label?.trim() || host.hostname?.trim() || "Host";
      onUpdateHosts((prevHosts) =>
        prevHosts.map((item) =>
          item.id === host.id ? { ...item, wol: undefined } : item,
        ),
      );
      if (draft?.mode === "edit" && draft.hostId === host.id) {
        setDraft(null);
      }
      toast.success(t("vault.wol.removeWolDone", { label }));
    },
    [draft?.hostId, draft?.mode, onUpdateHosts, t],
  );

  const openAddPanel = useCallback(() => {
    setDraftError(null);
    setDraft(createAddDraft(hostsWithoutWol));
  }, [hostsWithoutWol]);

  const openEditPanel = useCallback((host: Host) => {
    setDraftError(null);
    setDraft(createEditDraft(host));
  }, []);

  const handleSaveDraft = useCallback(() => {
    if (!draft) return;

    const normalizedMac = normalizeMacAddress(draft.mac);
    if (!normalizedMac) {
      setDraftError(t("hostDetails.wol.mac.invalid"));
      return;
    }

    const parsedPort = draft.portText.trim()
      ? Number(draft.portText.trim())
      : DEFAULT_WOL_PORT;
    if (!isValidWolPort(parsedPort)) {
      setDraftError(t("vault.wol.panel.errorPortInvalid"));
      return;
    }

    const parsedTimeout = draft.waitTimeoutText.trim()
      ? Number(draft.waitTimeoutText.trim())
      : DEFAULT_WOL_WAIT_TIMEOUT_SECONDS;

    const wolConfig: HostWolConfig = {
      mac: normalizedMac,
      broadcastAddress:
        draft.broadcastAddress.trim() || DEFAULT_WOL_BROADCAST_ADDRESS,
      port: parsedPort,
      waitForPort: draft.waitForPort,
      waitTimeoutSeconds: clampWolWaitTimeoutSeconds(parsedTimeout),
    };

    if (draft.mode === "edit") {
      const target = hosts.find((h) => h.id === draft.hostId);
      if (!target) {
        setDraft(null);
        return;
      }
      onUpdateHosts((prevHosts) =>
        prevHosts.map((item) =>
          item.id === target.id ? { ...item, wol: wolConfig } : item,
        ),
      );
      toast.success(
        t("vault.wol.panel.saved", {
          label: target.label?.trim() || target.hostname?.trim() || "Host",
        }),
      );
      setDraft(null);
      return;
    }

    if (draft.mode === "existing") {
      const target = hosts.find((h) => h.id === draft.hostId);
      if (!target) {
        setDraftError(t("vault.wol.panel.errorHostRequired"));
        return;
      }
      onUpdateHosts((prevHosts) =>
        prevHosts.map((item) =>
          item.id === target.id ? { ...item, wol: wolConfig } : item,
        ),
      );
      toast.success(
        t("vault.wol.panel.saved", {
          label: target.label?.trim() || target.hostname?.trim() || "Host",
        }),
      );
      setDraft(null);
      return;
    }

    const label = draft.label.trim();
    if (!label) {
      setDraftError(t("vault.wol.panel.errorLabelRequired"));
      return;
    }

    const newHost: Host = {
      id:
        typeof globalThis.crypto?.randomUUID === "function"
          ? globalThis.crypto.randomUUID()
          : `wol-host-${Date.now()}`,
      label,
      hostname: draft.hostname.trim(),
      port: 22,
      username: "",
      tags: [],
      os: "linux",
      protocol: "ssh",
      createdAt: Date.now(),
      wol: wolConfig,
    };

    onUpdateHosts((prevHosts) => [...prevHosts, newHost]);
    toast.success(t("vault.wol.panel.saved", { label }));
    setDraft(null);
  }, [draft, hosts, onUpdateHosts, t]);

  const handleQuickSend = useCallback(async () => {
    const normalizedMac = normalizeMacAddress(quickMac);
    if (!normalizedMac) {
      setQuickError(t("hostDetails.wol.mac.invalid"));
      return;
    }
    const parsedPort = quickPortText.trim()
      ? Number(quickPortText.trim())
      : DEFAULT_WOL_PORT;
    if (!isValidWolPort(parsedPort)) {
      setQuickError(t("vault.wol.panel.errorPortInvalid"));
      return;
    }
    const broadcastAddress =
      quickBroadcast.trim() || DEFAULT_WOL_BROADCAST_ADDRESS;

    setQuickError(null);
    setIsQuickSending(true);
    try {
      const result = await sendQuickWakePacket(
        {
          mac: normalizedMac,
          broadcastAddress,
          port: parsedPort,
        },
        t,
      );
      if (!result.ok) {
        setQuickError(result.error || t("common.error"));
        return;
      }
      setIsQuickWakeOpen(false);
    } finally {
      setIsQuickSending(false);
    }
  }, [quickBroadcast, quickMac, quickPortText, t]);

  const editingHost = useMemo(
    () => (draft?.mode === "edit" ? hosts.find((h) => h.id === draft.hostId) ?? null : null),
    [draft?.hostId, draft?.mode, hosts],
  );

  return (
    <div
      className="flex min-h-0 min-w-0 flex-1 overflow-hidden"
      data-section="vault-wol"
    >
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        <VaultPageHeader dataSection="vault-wol-header">
          <VaultHeaderSearch
            className="flex-1 min-w-[200px]"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t("vault.wol.searchPlaceholder")}
            aria-label={t("vault.wol.searchPlaceholder")}
            rightAdornment={
              search ? (
                <button
                  type="button"
                  className="text-muted-foreground hover:text-foreground cursor-pointer"
                  onClick={() => setSearch("")}
                  aria-label={t("common.clear")}
                >
                  <X size={14} />
                </button>
              ) : undefined
            }
          />

          <div className="flex items-center gap-2 shrink-0">
            <div className="flex items-center rounded-lg border border-border/60 bg-secondary/60 p-0.5">
              <Button
                type="button"
                variant={effectiveViewMode === "grid" ? "secondary" : "ghost"}
                size="icon"
                className={cn(vaultHeaderIconButtonClass, "h-8 w-8")}
                onClick={() => setViewMode("grid")}
                aria-label={t("vault.view.grid")}
              >
                <LayoutGrid size={15} />
              </Button>
              <Button
                type="button"
                variant={effectiveViewMode === "list" ? "secondary" : "ghost"}
                size="icon"
                className={cn(vaultHeaderIconButtonClass, "h-8 w-8")}
                onClick={() => setViewMode("list")}
                aria-label={t("vault.view.list")}
              >
                <ListIcon size={15} />
              </Button>
            </div>

            <Button
              type="button"
              variant="secondary"
              className={vaultHeaderSecondaryButtonClass}
              onClick={() => {
                setQuickError(null);
                setIsQuickWakeOpen(true);
              }}
              data-wol-action="quick-wake"
            >
              <Send size={14} />
              <span>{t("vault.wol.quickWake")}</span>
            </Button>

            <Button
              type="button"
              className="h-10 gap-2 px-4"
              onClick={openAddPanel}
              data-wol-action="add-wol"
            >
              <Plus size={16} />
              <span>{t("vault.wol.addButton")}</span>
            </Button>
          </div>
        </VaultPageHeader>

        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
          <div className="mb-3 flex items-center justify-between gap-2">
            <h2 className={vaultSectionTitleClass}>{t("vault.wol.title")}</h2>
            {filteredHosts.length > 0 && (
              <span className="text-xs text-muted-foreground">
                {t("vault.wol.count", { count: filteredHosts.length })}
              </span>
            )}
          </div>

          {allWolHosts.length === 0 ? (
            <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-border/60 bg-secondary/20 px-6 py-14 text-center">
              <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-emerald-500/12 text-emerald-500">
                <Power size={24} />
              </div>
              <h3 className="text-sm font-semibold text-foreground">
                {t("vault.wol.emptyTitle")}
              </h3>
              <p className="mt-1 max-w-md text-xs text-muted-foreground">
                {t("vault.wol.emptyDesc")}
              </p>
              <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                <Button type="button" size="sm" className="gap-2" onClick={openAddPanel}>
                  <Plus size={14} />
                  <span>{t("vault.wol.addButton")}</span>
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="gap-2"
                  onClick={() => {
                    setQuickError(null);
                    setIsQuickWakeOpen(true);
                  }}
                >
                  <Send size={14} />
                  <span>{t("vault.wol.quickWake")}</span>
                </Button>
              </div>
            </div>
          ) : filteredHosts.length === 0 ? (
            <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-border/60 bg-secondary/20 px-6 py-12 text-center">
              <h3 className="text-sm font-semibold text-foreground">
                {t("vault.wol.noMatchTitle")}
              </h3>
              <p className="mt-1 text-xs text-muted-foreground">
                {t("vault.wol.noMatchDesc")}
              </p>
            </div>
          ) : (
            <div
              className={cn(
                effectiveViewMode === "grid"
                  ? "grid grid-cols-[repeat(auto-fill,minmax(320px,1fr))] gap-3"
                  : "flex flex-col gap-1.5",
              )}
            >
              {filteredHosts.map((host) => {
                const wol = normalizeWolConfig(host.wol);
                if (!wol) return null;
                const displayLabel = host.label?.trim() || host.hostname?.trim() || "Host";
                const hasHostname = Boolean(host.hostname?.trim());
                const targetSummary = formatWolTargetSummary(wol);
                const wakePort = resolveHostWakeTargetPort(host);
                const isWaking = wakingHostIds.has(host.id);
                const isEditing = draft?.mode === "edit" && draft.hostId === host.id;

                return (
                  <ContextMenu key={host.id}>
                    <ContextMenuTrigger asChild>
                      <div
                        data-wol-host-id={host.id}
                        className={cn(
                          "group relative flex items-center gap-3 text-left transition-colors",
                          effectiveViewMode === "grid"
                            ? "soft-card elevate rounded-xl px-3.5 py-3"
                            : "rounded-lg border border-transparent px-3 py-2.5 hover:bg-secondary/60 hover:border-border/50",
                          isEditing && "ring-2 ring-primary/60",
                        )}
                      >
                        <DistroAvatar
                          host={host}
                          fallback={displayLabel}
                          size={effectiveViewMode === "grid" ? "lg" : "md"}
                        />

                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span className="truncate text-sm font-semibold text-foreground">
                              {displayLabel}
                            </span>
                            {host.group && (
                              <Badge
                                variant="secondary"
                                className="shrink-0 px-1.5 py-0 text-[10px] font-normal text-muted-foreground"
                              >
                                {host.group}
                              </Badge>
                            )}
                          </div>

                          <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
                            <span className="font-mono text-foreground/90">{wol.mac}</span>
                            {hasHostname && (
                              <span className="truncate font-mono opacity-80">
                                · {host.hostname}
                              </span>
                            )}
                          </div>

                          <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
                            <span className="font-mono opacity-80">{targetSummary}</span>
                            <span>·</span>
                            <span>
                              {wol.waitForPort !== false && hasHostname
                                ? t("vault.wol.waitPortSummary", {
                                    port: wakePort,
                                    timeout:
                                      wol.waitTimeoutSeconds ??
                                      DEFAULT_WOL_WAIT_TIMEOUT_SECONDS,
                                  })
                                : t("vault.wol.packetOnly")}
                            </span>
                          </div>
                        </div>

                        <div className="flex shrink-0 items-center gap-1">
                          <Tooltip>
                            <TooltipTrigger asChild>
                              <Button
                                type="button"
                                variant="secondary"
                                size="sm"
                                disabled={isWaking}
                                className="h-8 gap-1.5 px-2.5 text-xs bg-emerald-500/12 text-emerald-600 hover:bg-emerald-500/20 dark:text-emerald-400"
                                onClick={() => void handleWake(host)}
                                data-wol-wake={host.id}
                              >
                                {isWaking ? (
                                  <Loader2 size={13} className="animate-spin" />
                                ) : (
                                  <Power size={13} />
                                )}
                                <span>{t("vault.hosts.wake")}</span>
                              </Button>
                            </TooltipTrigger>
                            <TooltipContent side="top">
                              {t("vault.hosts.wake")} ({wol.mac})
                            </TooltipContent>
                          </Tooltip>

                          {hasHostname && (
                            <Tooltip>
                              <TooltipTrigger asChild>
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="icon"
                                  disabled={isWaking}
                                  className="h-8 w-8 text-amber-500 hover:bg-amber-500/12 hover:text-amber-600 dark:hover:text-amber-400"
                                  onClick={() => void handleWakeAndConnect(host)}
                                  aria-label={t("vault.hosts.wakeAndConnect")}
                                  data-wol-wake-connect={host.id}
                                >
                                  <Zap size={14} />
                                </Button>
                              </TooltipTrigger>
                              <TooltipContent side="top">
                                {t("vault.hosts.wakeAndConnect")}
                              </TooltipContent>
                            </Tooltip>
                          )}

                          <Tooltip>
                            <TooltipTrigger asChild>
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon"
                                className="h-8 w-8 text-muted-foreground hover:text-foreground"
                                onClick={() => openEditPanel(host)}
                                aria-label={t("vault.wol.editWol")}
                                data-wol-edit={host.id}
                              >
                                <Pencil size={14} />
                              </Button>
                            </TooltipTrigger>
                            <TooltipContent side="top">
                              {t("vault.wol.editWol")}
                            </TooltipContent>
                          </Tooltip>
                        </div>
                      </div>
                    </ContextMenuTrigger>

                    <ContextMenuContent>
                      <ContextMenuItem onClick={() => void handleWake(host)}>
                        <Power className="mr-2 h-4 w-4 text-emerald-500" />
                        {t("vault.hosts.wake")}
                      </ContextMenuItem>
                      {hasHostname && (
                        <ContextMenuItem onClick={() => void handleWakeAndConnect(host)}>
                          <Zap className="mr-2 h-4 w-4 text-amber-500" />
                          {t("vault.hosts.wakeAndConnect")}
                        </ContextMenuItem>
                      )}
                      <ContextMenuItem onClick={() => void handleCopyMac(wol.mac)}>
                        <Copy className="mr-2 h-4 w-4" />
                        {t("vault.wol.copyMac")}
                      </ContextMenuItem>
                      <ContextMenuSeparator />
                      <ContextMenuItem onClick={() => openEditPanel(host)}>
                        <Edit2 className="mr-2 h-4 w-4" />
                        {t("vault.wol.editWol")}
                      </ContextMenuItem>
                      <ContextMenuItem
                        onClick={() => {
                          setDraft(null);
                          onEditHost(host);
                        }}
                      >
                        <Settings2 className="mr-2 h-4 w-4" />
                        {t("vault.wol.editHost")}
                      </ContextMenuItem>
                      <ContextMenuSeparator />
                      <ContextMenuItem
                        className="text-destructive focus:text-destructive"
                        onClick={() => handleRemoveWol(host)}
                      >
                        <Trash2 className="mr-2 h-4 w-4" />
                        {t("vault.wol.removeWol")}
                      </ContextMenuItem>
                    </ContextMenuContent>
                  </ContextMenu>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Inline AsidePanel for adding/editing WOL config */}
      {draft && (
        <AsidePanel
          open
          layout="inline"
          dataSection="vault-wol-editor"
          title={
            draft.mode === "edit"
              ? t("vault.wol.panel.editTitle")
              : t("vault.wol.panel.addTitle")
          }
          subtitle={
            editingHost
              ? editingHost.label?.trim() || editingHost.hostname?.trim()
              : undefined
          }
          onClose={() => {
            setDraft(null);
            setDraftError(null);
          }}
        >
          <AsidePanelContent className="space-y-4">
            {draft.mode !== "edit" && (
              <div className="grid grid-cols-2 gap-1 rounded-lg bg-secondary/60 p-1">
                <button
                  type="button"
                  onClick={() => {
                    setDraftError(null);
                    setDraft((prev) =>
                      prev
                        ? {
                            ...prev,
                            mode: "existing",
                            hostId: prev.hostId || hostsWithoutWol[0]?.id || "",
                          }
                        : prev,
                    );
                  }}
                  className={cn(
                    "rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors cursor-pointer",
                    draft.mode === "existing"
                      ? "bg-background text-foreground shadow-sm"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {t("vault.wol.panel.modeExisting")}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setDraftError(null);
                    setDraft((prev) => (prev ? { ...prev, mode: "new" } : prev));
                  }}
                  className={cn(
                    "rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors cursor-pointer",
                    draft.mode === "new"
                      ? "bg-background text-foreground shadow-sm"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {t("vault.wol.panel.modeNew")}
                </button>
              </div>
            )}

            {draft.mode === "existing" && (
              <div className="space-y-1.5">
                <Label>{t("vault.wol.panel.selectHost")}</Label>
                {hostsWithoutWol.length === 0 ? (
                  <p className="rounded-md border border-border/60 bg-secondary/40 px-3 py-2 text-xs text-muted-foreground">
                    {t("vault.wol.panel.noAvailableHosts")}
                  </p>
                ) : (
                  <Select
                    value={draft.hostId}
                    onValueChange={(value) => {
                      setDraftError(null);
                      setDraft((prev) => (prev ? { ...prev, hostId: value } : prev));
                    }}
                  >
                    <SelectTrigger className="h-9 text-sm">
                      <SelectValue
                        placeholder={t("vault.wol.panel.selectHostPlaceholder")}
                      />
                    </SelectTrigger>
                    <SelectContent>
                      {hostsWithoutWol.map((host) => (
                        <SelectItem key={host.id} value={host.id}>
                          {host.label?.trim() || host.hostname}
                          {host.hostname ? ` (${host.hostname})` : ""}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              </div>
            )}

            {draft.mode === "new" && (
              <>
                <div className="space-y-1.5">
                  <Label htmlFor="wol-draft-label">{t("vault.wol.panel.label")}</Label>
                  <Input
                    id="wol-draft-label"
                    value={draft.label}
                    onChange={(e) => {
                      setDraftError(null);
                      setDraft((prev) => (prev ? { ...prev, label: e.target.value } : prev));
                    }}
                    placeholder={t("vault.wol.panel.labelPlaceholder")}
                    className="h-9 text-sm"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="wol-draft-hostname">
                    {t("vault.wol.panel.hostname")}
                  </Label>
                  <Input
                    id="wol-draft-hostname"
                    value={draft.hostname}
                    onChange={(e) => {
                      setDraftError(null);
                      setDraft((prev) =>
                        prev ? { ...prev, hostname: e.target.value } : prev,
                      );
                    }}
                    placeholder={t("vault.wol.panel.hostnamePlaceholder")}
                    className="h-9 font-mono text-sm"
                  />
                  <p className="text-[11px] text-muted-foreground">
                    {t("vault.wol.panel.hostnameHint")}
                  </p>
                </div>
              </>
            )}

            <div className="space-y-1.5">
              <Label htmlFor="wol-draft-mac">{t("hostDetails.wol.mac")}</Label>
              <Input
                id="wol-draft-mac"
                value={draft.mac}
                onChange={(e) => {
                  setDraftError(null);
                  setDraft((prev) => (prev ? { ...prev, mac: e.target.value } : prev));
                }}
                placeholder={t("hostDetails.wol.mac.placeholder")}
                className="h-9 font-mono text-sm"
              />
              <p className="text-[11px] text-muted-foreground">
                {t("hostDetails.wol.mac.desc")}
              </p>
            </div>

            <div className="grid grid-cols-[1fr_96px] gap-2.5">
              <div className="space-y-1.5">
                <Label htmlFor="wol-draft-broadcast">
                  {t("hostDetails.wol.broadcastAddress")}
                </Label>
                <Input
                  id="wol-draft-broadcast"
                  value={draft.broadcastAddress}
                  onChange={(e) => {
                    setDraftError(null);
                    setDraft((prev) =>
                      prev ? { ...prev, broadcastAddress: e.target.value } : prev,
                    );
                  }}
                  placeholder={DEFAULT_WOL_BROADCAST_ADDRESS}
                  className="h-9 font-mono text-sm"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="wol-draft-port">{t("hostDetails.wol.port")}</Label>
                <Input
                  id="wol-draft-port"
                  type="number"
                  min={1}
                  max={65535}
                  value={draft.portText}
                  onChange={(e) => {
                    setDraftError(null);
                    setDraft((prev) =>
                      prev ? { ...prev, portText: e.target.value } : prev,
                    );
                  }}
                  className="h-9 font-mono text-sm"
                />
              </div>
            </div>

            <div className="flex items-center justify-between gap-3 rounded-lg border border-border/50 bg-secondary/30 px-3 py-2.5">
              <div className="min-w-0">
                <div className="text-xs font-medium text-foreground">
                  {t("hostDetails.wol.waitForPort")}
                </div>
                <p className="text-[11px] text-muted-foreground">
                  {t("hostDetails.wol.waitForPort.desc")}
                </p>
              </div>
              <Switch
                checked={draft.waitForPort}
                onCheckedChange={(checked) =>
                  setDraft((prev) => (prev ? { ...prev, waitForPort: checked } : prev))
                }
              />
            </div>

            {draft.waitForPort && (
              <div className="space-y-1.5">
                <Label htmlFor="wol-draft-timeout">
                  {t("hostDetails.wol.waitTimeout")}
                </Label>
                <Input
                  id="wol-draft-timeout"
                  type="number"
                  min={MIN_WOL_WAIT_TIMEOUT_SECONDS}
                  max={MAX_WOL_WAIT_TIMEOUT_SECONDS}
                  value={draft.waitTimeoutText}
                  onChange={(e) => {
                    setDraftError(null);
                    setDraft((prev) =>
                      prev ? { ...prev, waitTimeoutText: e.target.value } : prev,
                    );
                  }}
                  className="h-9 font-mono text-sm"
                />
                <p className="text-[11px] text-muted-foreground">
                  {t("hostDetails.wol.waitTimeout.desc")}
                </p>
              </div>
            )}

            {draftError && (
              <p className="text-xs text-destructive" role="alert">
                {draftError}
              </p>
            )}
          </AsidePanelContent>

          <AsidePanelFooter className="flex items-center justify-between gap-2">
            {editingHost ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="text-destructive hover:text-destructive"
                onClick={() => handleRemoveWol(editingHost)}
              >
                <Trash2 size={14} className="mr-1.5" />
                {t("vault.wol.removeWol")}
              </Button>
            ) : (
              <div />
            )}

            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => {
                  setDraft(null);
                  setDraftError(null);
                }}
              >
                {t("common.cancel")}
              </Button>
              <Button
                type="button"
                size="sm"
                onClick={handleSaveDraft}
                data-wol-editor-save="true"
              >
                {t("common.save")}
              </Button>
            </div>
          </AsidePanelFooter>
        </AsidePanel>
      )}

      {/* Quick Wake Dialog */}
      <Dialog
        open={isQuickWakeOpen}
        onOpenChange={(open) => {
          setIsQuickWakeOpen(open);
          if (!open) setQuickError(null);
        }}
      >
        <DialogContent className="sm:max-w-[420px]">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Power size={18} className="text-emerald-500" />
              <span>{t("vault.wol.quickWake")}</span>
            </DialogTitle>
            <DialogDescription>{t("vault.wol.quickWakeDesc")}</DialogDescription>
          </DialogHeader>

          <div className="space-y-3 py-2">
            <div className="space-y-1.5">
              <Label htmlFor="wol-quick-mac">{t("hostDetails.wol.mac")}</Label>
              <Input
                id="wol-quick-mac"
                value={quickMac}
                onChange={(e) => {
                  setQuickError(null);
                  setQuickMac(e.target.value);
                }}
                placeholder={t("hostDetails.wol.mac.placeholder")}
                className="font-mono text-sm"
                autoFocus
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !isQuickSending) {
                    e.preventDefault();
                    void handleQuickSend();
                  }
                }}
              />
            </div>

            <div className="grid grid-cols-[1fr_96px] gap-2.5">
              <div className="space-y-1.5">
                <Label htmlFor="wol-quick-broadcast">
                  {t("hostDetails.wol.broadcastAddress")}
                </Label>
                <Input
                  id="wol-quick-broadcast"
                  value={quickBroadcast}
                  onChange={(e) => {
                    setQuickError(null);
                    setQuickBroadcast(e.target.value);
                  }}
                  placeholder={DEFAULT_WOL_BROADCAST_ADDRESS}
                  className="font-mono text-sm"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="wol-quick-port">{t("hostDetails.wol.port")}</Label>
                <Input
                  id="wol-quick-port"
                  type="number"
                  min={1}
                  max={65535}
                  value={quickPortText}
                  onChange={(e) => {
                    setQuickError(null);
                    setQuickPortText(e.target.value);
                  }}
                  className="font-mono text-sm"
                />
              </div>
            </div>

            {quickError && (
              <p className="text-xs text-destructive" role="alert">
                {quickError}
              </p>
            )}
          </div>

          <DialogFooter>
            <Button
              type="button"
              variant="ghost"
              onClick={() => setIsQuickWakeOpen(false)}
              disabled={isQuickSending}
            >
              {t("common.cancel")}
            </Button>
            <Button
              type="button"
              onClick={() => void handleQuickSend()}
              disabled={isQuickSending}
              data-wol-quick-send="true"
            >
              {isQuickSending ? (
                <>
                  <Loader2 size={14} className="mr-1.5 animate-spin" />
                  <span>{t("vault.wol.sending")}</span>
                </>
              ) : (
                <>
                  <Send size={14} className="mr-1.5" />
                  <span>{t("vault.wol.sendPacket")}</span>
                </>
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
};

export default WolView;
