import {
  ClipboardCopy,
  Copy,
  Edit2,
  Eye,
  LayoutGrid,
  List as ListIcon,
  Pencil,
  Plug,
  Plus,
  Trash2,
  X,
} from "lucide-react";
import React, { useCallback, useMemo, useState } from "react";
import { useI18n } from "../application/i18n/I18nProvider";
import { useStoredViewMode } from "../application/state/useStoredViewMode";
import { sanitizeHost } from "../domain/host";
import type { Host } from "../domain/models";
import { type RemoteDesktopProtocol } from "../domain/remoteDesktop";
import {
  filterVncHosts,
  formatHostVncEndpoint,
  getHostVncMode,
  getHostVncPort,
  getVncDisplayNumber,
} from "../domain/vncHosts";
import { STORAGE_KEY_VAULT_VNC_VIEW_MODE } from "../infrastructure/config/storageKeys";
import { cn } from "../lib/utils";
import { DistroAvatar } from "./DistroAvatar";
import { WakeOnLanMenuItems } from "./host/HostTreeContextMenus";
import {
  SshTunnelIcon,
  SystemVncClientIcon,
  VncProtocolIcon,
} from "./icons/RemoteDesktopIcons";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "./ui/context-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip";
import { VaultDeleteConfirmDialog } from "./vault/VaultDeleteConfirmDialog";
import {
  VaultHeaderSearch,
  VaultPageHeader,
  vaultHeaderIconButtonClass,
  vaultSectionTitleClass,
} from "./vault/VaultPageHeader";

export interface VncViewProps {
  hosts: Host[];
  hostClickBehavior?: "connect" | "select";
  onConnect: (host: Host) => void;
  onConnectRemoteDesktop?: (host: Host, protocol: RemoteDesktopProtocol) => void;
  onOpenSystemRemoteDesktop?: (host: Host, protocol: RemoteDesktopProtocol) => void;
  onNewVncHost: () => void;
  onEditHost: (host: Host) => void;
  onDuplicateHost: (host: Host) => void;
  onCopyHostname: (host: Host) => void;
  onCopyCredentials: (host: Host) => void;
  onDeleteHost: (hostId: string) => void;
}

const VncView: React.FC<VncViewProps> = ({
  hosts,
  hostClickBehavior = "select",
  onConnect,
  onConnectRemoteDesktop,
  onOpenSystemRemoteDesktop,
  onNewVncHost,
  onEditHost,
  onDuplicateHost,
  onCopyHostname,
  onCopyCredentials,
  onDeleteHost,
}) => {
  const { t } = useI18n();
  const [search, setSearch] = useState("");
  const [viewMode, setViewMode] = useStoredViewMode(
    STORAGE_KEY_VAULT_VNC_VIEW_MODE,
    "grid",
  );
  const effectiveViewMode = viewMode === "list" ? "list" : "grid";
  const [selectedHostId, setSelectedHostId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Host | null>(null);

  const allVncHosts = useMemo(() => filterVncHosts(hosts, ""), [hosts]);
  const filteredHosts = useMemo(() => filterVncHosts(hosts, search), [hosts, search]);

  const handleConnectVnc = useCallback(
    (host: Host) => {
      const safeHost = sanitizeHost(host);
      if (onConnectRemoteDesktop) {
        onConnectRemoteDesktop(safeHost, "vnc");
      } else {
        onConnect(safeHost);
      }
    },
    [onConnect, onConnectRemoteDesktop],
  );

  const handleCardClick = useCallback(
    (host: Host) => {
      setSelectedHostId(host.id);
      if (hostClickBehavior === "connect") {
        handleConnectVnc(host);
      }
    },
    [handleConnectVnc, hostClickBehavior],
  );

  const handleCardDoubleClick = useCallback(
    (host: Host) => {
      if (hostClickBehavior !== "connect") {
        handleConnectVnc(host);
      }
    },
    [handleConnectVnc, hostClickBehavior],
  );

  return (
    <div
      className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
      data-section="vault-vnc"
    >
      <VaultPageHeader dataSection="vault-vnc-header">
        <VaultHeaderSearch
          className="flex-1 min-w-[200px]"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder={t("vault.vnc.searchPlaceholder")}
          aria-label={t("vault.vnc.searchPlaceholder")}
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
            className="h-10 gap-2 px-4"
            onClick={onNewVncHost}
            data-vnc-action="new-host"
          >
            <Plus size={16} />
            <span>{t("vault.hosts.newVncHost")}</span>
          </Button>
        </div>
      </VaultPageHeader>

      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
        <div className="mb-3 flex items-center justify-between gap-2">
          <h2 className={vaultSectionTitleClass}>{t("vault.vnc.title")}</h2>
          {filteredHosts.length > 0 && (
            <span className="text-xs text-muted-foreground">
              {t("vault.vnc.count", { count: filteredHosts.length })}
            </span>
          )}
        </div>

        {allVncHosts.length === 0 ? (
          <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-border/60 bg-secondary/20 px-6 py-14 text-center">
            <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-teal-500/12 text-teal-500">
              <VncProtocolIcon size={24} />
            </div>
            <h3 className="text-sm font-semibold text-foreground">
              {t("vault.vnc.emptyTitle")}
            </h3>
            <p className="mt-1 max-w-md text-xs text-muted-foreground">
              {t("vault.vnc.emptyDesc")}
            </p>
            <Button
              type="button"
              className="mt-4 gap-2"
              size="sm"
              onClick={onNewVncHost}
            >
              <Plus size={14} />
              <span>{t("vault.hosts.newVncHost")}</span>
            </Button>
          </div>
        ) : filteredHosts.length === 0 ? (
          <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-border/60 bg-secondary/20 px-6 py-12 text-center">
            <h3 className="text-sm font-semibold text-foreground">
              {t("vault.vnc.noMatchTitle")}
            </h3>
            <p className="mt-1 text-xs text-muted-foreground">
              {t("vault.vnc.noMatchDesc")}
            </p>
          </div>
        ) : (
          <div
            className={cn(
              effectiveViewMode === "grid"
                ? "grid grid-cols-[repeat(auto-fill,minmax(300px,1fr))] gap-3"
                : "flex flex-col gap-1.5",
            )}
          >
            {filteredHosts.map((host) => {
              const mode = getHostVncMode(host);
              const port = getHostVncPort(host);
              const displayNumber = getVncDisplayNumber(port);
              const endpoint = formatHostVncEndpoint(host);
              const isTunneled = mode === "companion" && host.vncConfig?.tunnelViaHostSsh === true;
              const isViewOnly = host.vncConfig?.viewOnly === true;
              const isSelected = selectedHostId === host.id;
              const displayLabel = host.label?.trim() || host.hostname?.trim() || "VNC";
              const badges = (
                <>
                  <Badge
                    variant="secondary"
                    className="shrink-0 bg-teal-500/12 text-teal-600 dark:text-teal-400 border-teal-500/20 px-1.5 py-0 text-[10px]"
                  >
                    {mode === "standalone"
                      ? t("vault.vnc.mode.standalone")
                      : t("vault.vnc.mode.companion")}
                  </Badge>
                  {isTunneled && (
                    <Badge
                      variant="outline"
                      className="shrink-0 gap-1 px-1.5 py-0 text-[10px] text-muted-foreground"
                    >
                      <SshTunnelIcon size={10} />
                      <span>{t("vault.vnc.badge.tunnel")}</span>
                    </Badge>
                  )}
                  {isViewOnly && (
                    <Badge
                      variant="outline"
                      className="shrink-0 gap-1 px-1.5 py-0 text-[10px] text-muted-foreground"
                    >
                      <Eye size={10} />
                      <span>{t("vault.vnc.badge.viewOnly")}</span>
                    </Badge>
                  )}
                </>
              );
              const metadataLine = (
                <div
                  className={cn(
                    "flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground",
                    effectiveViewMode === "grid" ? "mt-1" : "mt-0.5",
                  )}
                >
                  <span className="max-w-full truncate font-mono" title={endpoint}>
                    {endpoint}
                  </span>
                  {displayNumber !== null && (
                    <span className="shrink-0 text-[11px] opacity-80">
                      {t("vault.vnc.display", { display: displayNumber })}
                    </span>
                  )}
                  {host.group && (
                    <span
                      className="max-w-full truncate text-[11px] opacity-75"
                      title={host.group}
                    >
                      · {host.group}
                    </span>
                  )}
                </div>
              );
              const actionButtons = (
                <div
                  className="flex shrink-0 items-center gap-1"
                  onClick={(e) => e.stopPropagation()}
                  onDoubleClick={(e) => e.stopPropagation()}
                >
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    className="h-8 gap-1.5 px-2.5 text-xs bg-teal-500/12 text-teal-600 hover:bg-teal-500/20 dark:text-teal-400"
                    onClick={() => handleConnectVnc(host)}
                    data-vnc-connect={host.id}
                  >
                    <VncProtocolIcon size={14} />
                    <span>{t("vault.hosts.connect")}</span>
                  </Button>

                  {onOpenSystemRemoteDesktop && (
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="h-8 w-8 text-muted-foreground hover:text-foreground"
                          onClick={() => onOpenSystemRemoteDesktop(sanitizeHost(host), "vnc")}
                          aria-label={t("vault.hosts.openInSystemVnc")}
                        >
                          <SystemVncClientIcon size={14} />
                        </Button>
                      </TooltipTrigger>
                      <TooltipContent side="top">
                        {t("vault.hosts.openInSystemVnc")}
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
                        onClick={() => onEditHost(host)}
                        aria-label={t("action.edit")}
                      >
                        <Pencil size={14} />
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent side="top">{t("action.edit")}</TooltipContent>
                  </Tooltip>
                </div>
              );

              return (
                <ContextMenu key={host.id}>
                  <ContextMenuTrigger asChild>
                    <div
                      role="button"
                      tabIndex={0}
                      data-vnc-host-id={host.id}
                      data-vnc-view-mode={effectiveViewMode}
                      onClick={() => handleCardClick(host)}
                      onDoubleClick={() => handleCardDoubleClick(host)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          handleConnectVnc(host);
                        }
                      }}
                      className={cn(
                        "group relative flex text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring cursor-pointer",
                        effectiveViewMode === "grid"
                          ? "soft-card elevate flex-col justify-between gap-3 rounded-xl px-3.5 py-3"
                          : "items-center gap-3 rounded-lg border border-transparent px-3 py-2.5 hover:bg-secondary/60 hover:border-border/50",
                        isSelected && "ring-2 ring-primary/60",
                      )}
                    >
                      {effectiveViewMode === "grid" ? (
                        <>
                          <div className="flex min-w-0 items-start gap-3">
                            <DistroAvatar
                              host={host}
                              fallback={displayLabel}
                              size="lg"
                            />

                            <div className="min-w-0 flex-1">
                              <div
                                className="truncate text-sm font-semibold leading-5 text-foreground"
                                title={displayLabel}
                                data-vnc-host-label={host.id}
                              >
                                {displayLabel}
                              </div>
                              {metadataLine}
                            </div>
                          </div>

                          <div
                            className="flex items-center justify-between gap-2 border-t border-border/40 pt-2.5"
                            data-vnc-card-footer={host.id}
                          >
                            <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                              {badges}
                            </div>
                            {actionButtons}
                          </div>
                        </>
                      ) : (
                        <>
                          <DistroAvatar
                            host={host}
                            fallback={displayLabel}
                            size="md"
                          />

                          <div className="min-w-0 flex-1">
                            <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                              <span
                                className="max-w-full truncate text-sm font-semibold text-foreground"
                                title={displayLabel}
                                data-vnc-host-label={host.id}
                              >
                                {displayLabel}
                              </span>
                              {badges}
                            </div>
                            {metadataLine}
                          </div>

                          {actionButtons}
                        </>
                      )}
                    </div>
                  </ContextMenuTrigger>

                  <ContextMenuContent>
                    <ContextMenuItem onClick={() => handleConnectVnc(host)}>
                      <Plug className="mr-2 h-4 w-4 text-teal-500" />
                      {t("vault.hosts.connectVnc")}
                    </ContextMenuItem>
                    {onOpenSystemRemoteDesktop && (
                      <ContextMenuItem
                        onClick={() => onOpenSystemRemoteDesktop(sanitizeHost(host), "vnc")}
                      >
                        <SystemVncClientIcon size={15} className="mr-2 text-teal-500/85" />
                        {t("vault.hosts.openInSystemVnc")}
                      </ContextMenuItem>
                    )}
                    <WakeOnLanMenuItems host={host} onConnect={handleConnectVnc} />
                    <ContextMenuSeparator />
                    <ContextMenuItem onClick={() => onEditHost(host)}>
                      <Edit2 className="mr-2 h-4 w-4" />
                      {t("action.edit")}
                    </ContextMenuItem>
                    <ContextMenuItem onClick={() => onDuplicateHost(host)}>
                      <Copy className="mr-2 h-4 w-4" />
                      {t("action.duplicate")}
                    </ContextMenuItem>
                    <ContextMenuItem onClick={() => onCopyHostname(host)}>
                      <Copy className="mr-2 h-4 w-4" />
                      {t("terminal.statusbar.copyHostname.label")}
                    </ContextMenuItem>
                    <ContextMenuItem onClick={() => onCopyCredentials(host)}>
                      <ClipboardCopy className="mr-2 h-4 w-4" />
                      {t("vault.hosts.copyCredentials")}
                    </ContextMenuItem>
                    <ContextMenuSeparator />
                    <ContextMenuItem
                      className="text-destructive focus:text-destructive"
                      onClick={() => setDeleteTarget(host)}
                    >
                      <Trash2 className="mr-2 h-4 w-4" />
                      {t("action.delete")}
                    </ContextMenuItem>
                  </ContextMenuContent>
                </ContextMenu>
              );
            })}
          </div>
        )}
      </div>

      <VaultDeleteConfirmDialog
        open={Boolean(deleteTarget)}
        title={t("vault.vnc.deleteConfirmTitle")}
        description={t("vault.vnc.deleteConfirmDesc", {
          label: deleteTarget?.label || deleteTarget?.hostname || "",
        })}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null);
        }}
        onConfirm={() => {
          if (deleteTarget) {
            onDeleteHost(deleteTarget.id);
          }
          setDeleteTarget(null);
        }}
      />
    </div>
  );
};

export default VncView;
