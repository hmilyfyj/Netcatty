import {
  Bookmark,
  Check,
  Copy,
  Loader2,
  Play,
  Radio,
  Save,
  Send,
  Square,
  Trash2,
  Users,
} from 'lucide-react';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useI18n } from '../application/i18n/I18nProvider';
import { useSocketDebuggerState } from '../application/state/useSocketDebuggerState';
import {
  formatBytes,
  type SocketLineEnding,
  type SocketLogEntry,
  type SocketPayloadFormat,
  type SocketPreset,
  type SocketProtocol,
} from '../domain/socketDebugger';
import { cn } from '../lib/utils';
import { Badge } from './ui/badge';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { Label } from './ui/label';
import { Popover, PopoverContent, PopoverTrigger } from './ui/popover';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from './ui/select';
import { Switch } from './ui/switch';
import { Textarea } from './ui/textarea';
import { toast } from './ui/toast';
import { VaultPageHeader, vaultHeaderSecondaryButtonClass } from './vault/VaultPageHeader';

function formatTimestamp(ts: number): string {
  const date = new Date(ts);
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  const ss = String(date.getSeconds()).padStart(2, '0');
  const ms = String(date.getMilliseconds()).padStart(3, '0');
  return `${hh}:${mm}:${ss}.${ms}`;
}

function formatByteCount(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatPresetSummary(preset: SocketPreset): string {
  if (preset.protocol === 'ws-client') {
    return preset.url || 'ws://';
  }
  if (preset.protocol === 'udp') {
    const target = preset.host && preset.port ? `${preset.host}:${preset.port}` : '';
    const local = preset.localPort !== undefined ? `local :${preset.localPort}` : '';
    return [target, local].filter(Boolean).join(' · ') || 'UDP';
  }
  const host = preset.host || (preset.protocol === 'tcp-server' ? '0.0.0.0' : '127.0.0.1');
  return `${host}:${preset.port}`;
}

const PROTOCOL_OPTIONS: readonly { id: SocketProtocol; labelKey: string }[] = [
  { id: 'tcp-client', labelKey: 'socketDebugger.protocol.tcpClient' },
  { id: 'tcp-server', labelKey: 'socketDebugger.protocol.tcpServer' },
  { id: 'udp', labelKey: 'socketDebugger.protocol.udp' },
  { id: 'ws-client', labelKey: 'socketDebugger.protocol.wsClient' },
];

const FORMAT_OPTIONS: readonly { id: SocketPayloadFormat; label: string }[] = [
  { id: 'utf8', label: 'UTF-8' },
  { id: 'hex', label: 'HEX' },
  { id: 'base64', label: 'Base64' },
];

const LINE_ENDING_OPTIONS: readonly { id: SocketLineEnding; labelKey: string }[] = [
  { id: 'none', labelKey: 'socketDebugger.lineEnding.none' },
  { id: 'lf', labelKey: 'socketDebugger.lineEnding.lf' },
  { id: 'crlf', labelKey: 'socketDebugger.lineEnding.crlf' },
];

const SocketDebuggerView: React.FC = () => {
  const { t } = useI18n();
  const state = useSocketDebuggerState();

  const [displayFormat, setDisplayFormat] = useState<SocketPayloadFormat>('utf8');
  const [autoScroll, setAutoScroll] = useState<boolean>(true);
  const [composerInput, setComposerInput] = useState<string>('');
  const [sendError, setSendError] = useState<string | null>(null);
  const [copiedEntryId, setCopiedEntryId] = useState<string | null>(null);
  const [presetsOpen, setPresetsOpen] = useState<boolean>(false);
  const [presetName, setPresetName] = useState<string>('');

  const logBottomRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!autoScroll) return;
    logBottomRef.current?.scrollIntoView({ behavior: 'auto', block: 'end' });
  }, [autoScroll, state.logs.length]);

  const handleToggleConnection = useCallback(async () => {
    if (state.isActive || state.isBusy) {
      await state.disconnect();
      return;
    }
    const res = await state.connect();
    if (!res.ok && res.error) {
      toast.error(res.error, t('socketDebugger.title'));
    }
  }, [state, t]);

  const handleSend = useCallback(async () => {
    setSendError(null);
    const res = await state.send(composerInput);
    if (!res.ok) {
      setSendError(res.error || t('socketDebugger.error.sendFailed'));
      return;
    }
    setComposerInput('');
  }, [composerInput, state, t]);

  const handleComposerKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
      if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
        event.preventDefault();
        if (state.isActive) {
          void handleSend();
        }
      }
    },
    [handleSend, state.isActive],
  );

  const handleCopyEntry = useCallback(
    async (entry: SocketLogEntry) => {
      const content =
        entry.direction === 'sys'
          ? entry.text ?? ''
          : formatBytes(entry.base64Data, displayFormat);
      try {
        await navigator.clipboard.writeText(content);
        setCopiedEntryId(entry.id);
        setTimeout(() => {
          setCopiedEntryId((prev) => (prev === entry.id ? null : prev));
        }, 1500);
      } catch {
        toast.error(t('socketDebugger.error.copyFailed'));
      }
    },
    [displayFormat, t],
  );

  const handleSavePreset = useCallback(() => {
    const trimmed = presetName.trim();
    if (!trimmed) return;
    const created = state.savePreset(trimmed);
    if (created) {
      setPresetName('');
      toast.success(t('socketDebugger.presets.saved', { name: created.name }));
    }
  }, [presetName, state, t]);

  const handleSelectPreset = useCallback(
    (preset: SocketPreset) => {
      if (state.isActive) {
        void state.disconnect();
      }
      state.loadPreset(preset);
      setPresetsOpen(false);
    },
    [state],
  );

  const statusMeta = (() => {
    switch (state.status) {
      case 'connected':
        return {
          dotClass: 'bg-emerald-500',
          badgeClass: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400',
          label: t('socketDebugger.status.connected'),
        };
      case 'listening':
        return {
          dotClass: 'bg-sky-500 animate-pulse',
          badgeClass: 'border-sky-500/30 bg-sky-500/10 text-sky-600 dark:text-sky-400',
          label: t('socketDebugger.status.listening'),
        };
      case 'connecting':
      case 'closing':
        return {
          dotClass: 'bg-amber-500 animate-pulse',
          badgeClass: 'border-amber-500/30 bg-amber-500/10 text-amber-600 dark:text-amber-400',
          label: t('socketDebugger.status.connecting'),
        };
      case 'error':
        return {
          dotClass: 'bg-destructive',
          badgeClass: 'border-destructive/30 bg-destructive/10 text-destructive',
          label: t('socketDebugger.status.error'),
        };
      default:
        return {
          dotClass: 'bg-muted-foreground/50',
          badgeClass: 'border-border/60 bg-secondary/60 text-muted-foreground',
          label: t('socketDebugger.status.idle'),
        };
    }
  })();

  const isListenerProtocol = state.protocol === 'tcp-server' || state.protocol === 'udp';
  const connectButtonLabel = state.isActive
    ? isListenerProtocol
      ? t('socketDebugger.action.stop')
      : t('socketDebugger.action.disconnect')
    : isListenerProtocol
      ? t('socketDebugger.action.listen')
      : t('socketDebugger.action.connect');

  const payloadPlaceholder =
    state.payloadFormat === 'hex'
      ? t('socketDebugger.composer.placeholderHex')
      : state.payloadFormat === 'base64'
        ? t('socketDebugger.composer.placeholderBase64')
        : t('socketDebugger.composer.placeholderUtf8');

  return (
    <div
      className="flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-background"
      data-section="socket-debugger"
    >
      {/* Top Header: Protocol selector, status badge, saved presets */}
      <VaultPageHeader dataSection="socket-debugger-header">
        <div className="flex items-center gap-2 min-w-0">
          <Radio size={16} className="shrink-0 text-primary" />
          <h2 className="text-sm font-semibold tracking-tight text-foreground truncate">
            {t('socketDebugger.title')}
          </h2>
        </div>

        {/* Protocol Tabs */}
        <div
          className="inline-flex items-center rounded-md bg-muted/70 p-0.5 border border-border/50"
          role="tablist"
          aria-label={t('socketDebugger.protocol.label')}
        >
          {PROTOCOL_OPTIONS.map((item) => {
            const selected = state.protocol === item.id;
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={selected}
                disabled={state.isActive || state.isBusy}
                onClick={() => state.setProtocol(item.id)}
                className={cn(
                  'rounded px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap',
                  'disabled:cursor-not-allowed disabled:opacity-50',
                  selected
                    ? 'bg-background text-foreground shadow-xs'
                    : 'text-muted-foreground hover:text-foreground',
                )}
              >
                {t(item.labelKey)}
              </button>
            );
          })}
        </div>

        <div className="flex-1" />

        {/* Status Indicator Badge */}
        <div className="flex items-center gap-2">
          <Badge
            variant="outline"
            className={cn('gap-1.5 px-2.5 py-1 font-medium text-xs', statusMeta.badgeClass)}
          >
            <span className={cn('h-1.5 w-1.5 rounded-full', statusMeta.dotClass)} />
            <span>{statusMeta.label}</span>
            {state.localEndpoint && state.isActive && (
              <span className="font-mono text-[11px] opacity-80">
                ({state.localEndpoint})
              </span>
            )}
          </Badge>

          {/* Saved Presets Popover */}
          <Popover open={presetsOpen} onOpenChange={setPresetsOpen}>
            <PopoverTrigger asChild>
              <Button
                variant="secondary"
                size="sm"
                className={cn(vaultHeaderSecondaryButtonClass, 'h-8 px-2.5 text-xs')}
              >
                <Bookmark size={13} />
                <span>{t('socketDebugger.presets.button')}</span>
                {state.presets.length > 0 && (
                  <span className="rounded bg-foreground/10 px-1.5 py-0.2 text-[10px] font-semibold">
                    {state.presets.length}
                  </span>
                )}
              </Button>
            </PopoverTrigger>
            <PopoverContent align="end" className="w-80 p-3 space-y-3">
              <div className="space-y-1.5">
                <Label className="text-xs font-medium text-muted-foreground">
                  {t('socketDebugger.presets.saveTitle')}
                </Label>
                <div className="flex items-center gap-1.5">
                  <Input
                    value={presetName}
                    onChange={(e) => setPresetName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        handleSavePreset();
                      }
                    }}
                    placeholder={t('socketDebugger.presets.namePlaceholder')}
                    className="h-8 text-xs"
                  />
                  <Button
                    size="sm"
                    className="h-8 px-2.5 shrink-0"
                    disabled={!presetName.trim()}
                    onClick={handleSavePreset}
                  >
                    <Save size={13} className="mr-1" />
                    {t('common.save')}
                  </Button>
                </div>
              </div>

              <div className="border-t border-border/60 pt-2">
                <div className="text-xs font-medium text-muted-foreground mb-1.5">
                  {t('socketDebugger.presets.savedList')}
                </div>
                {state.presets.length === 0 ? (
                  <p className="text-xs text-muted-foreground/80 py-3 text-center">
                    {t('socketDebugger.presets.empty')}
                  </p>
                ) : (
                  <div className="max-h-56 overflow-y-auto space-y-1">
                    {state.presets.map((preset) => (
                      <div
                        key={preset.id}
                        className="group flex items-center gap-2 rounded-md border border-transparent hover:border-border/60 hover:bg-muted/50 px-2 py-1.5 transition-colors"
                      >
                        <button
                          type="button"
                          onClick={() => handleSelectPreset(preset)}
                          className="min-w-0 flex-1 text-left"
                        >
                          <div className="flex items-center gap-1.5">
                            <span className="text-xs font-medium text-foreground truncate">
                              {preset.name}
                            </span>
                            <Badge variant="secondary" className="px-1.5 py-0 text-[10px] font-mono uppercase">
                              {preset.protocol}
                            </Badge>
                          </div>
                          <div className="text-[11px] font-mono text-muted-foreground truncate">
                            {formatPresetSummary(preset)}
                          </div>
                        </button>
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-6 w-6 opacity-0 group-hover:opacity-100 text-muted-foreground hover:text-destructive shrink-0"
                          aria-label={t('common.delete')}
                          onClick={() => state.deletePreset(preset.id)}
                        >
                          <Trash2 size={12} />
                        </Button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </PopoverContent>
          </Popover>
        </div>
      </VaultPageHeader>

      {/* Connection Bar */}
      <div className="shrink-0 border-b border-border/50 bg-secondary/20 px-4 py-2.5 space-y-2">
        <div className="flex flex-wrap items-end gap-2">
          {state.protocol === 'ws-client' ? (
            <div className="min-w-[260px] flex-1 space-y-1">
              <Label htmlFor="socket-ws-url" className="text-[11px] text-muted-foreground">
                {t('socketDebugger.field.wsUrl')}
              </Label>
              <Input
                id="socket-ws-url"
                value={state.url}
                disabled={state.isActive || state.isBusy}
                onChange={(e) => state.setUrl(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !state.isActive && !state.isBusy) {
                    void handleToggleConnection();
                  }
                }}
                placeholder="ws://127.0.0.1:8080/ws"
                className="h-9 font-mono text-xs bg-background"
              />
            </div>
          ) : (
            <>
              <div className="min-w-[180px] flex-1 space-y-1">
                <Label htmlFor="socket-host" className="text-[11px] text-muted-foreground">
                  {state.protocol === 'tcp-server'
                    ? t('socketDebugger.field.bindAddress')
                    : state.protocol === 'udp'
                      ? t('socketDebugger.field.targetHost')
                      : t('socketDebugger.field.host')}
                </Label>
                <Input
                  id="socket-host"
                  value={state.host}
                  disabled={state.isActive || state.isBusy}
                  onChange={(e) => state.setHost(e.target.value)}
                  placeholder={state.protocol === 'tcp-server' ? '0.0.0.0' : '127.0.0.1'}
                  className="h-9 font-mono text-xs bg-background"
                />
              </div>

              <div className="w-28 space-y-1">
                <Label htmlFor="socket-port" className="text-[11px] text-muted-foreground">
                  {state.protocol === 'tcp-server'
                    ? t('socketDebugger.field.listenPort')
                    : state.protocol === 'udp'
                      ? t('socketDebugger.field.targetPort')
                      : t('socketDebugger.field.port')}
                </Label>
                <Input
                  id="socket-port"
                  value={state.portText}
                  disabled={state.isActive || state.isBusy}
                  onChange={(e) => state.setPortText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !state.isActive && !state.isBusy) {
                      void handleToggleConnection();
                    }
                  }}
                  placeholder={state.protocol === 'tcp-server' ? '8080' : '8080'}
                  className="h-9 font-mono text-xs bg-background"
                />
              </div>

              {state.protocol === 'udp' && (
                <div className="w-32 space-y-1">
                  <Label htmlFor="socket-local-port" className="text-[11px] text-muted-foreground">
                    {t('socketDebugger.field.localPort')}
                  </Label>
                  <Input
                    id="socket-local-port"
                    value={state.localPortText}
                    disabled={state.isActive || state.isBusy}
                    onChange={(e) => state.setLocalPortText(e.target.value)}
                    placeholder={t('socketDebugger.field.autoPort')}
                    className="h-9 font-mono text-xs bg-background"
                  />
                </div>
              )}
            </>
          )}

          <Button
            size="sm"
            variant={state.isActive ? 'destructive' : 'default'}
            disabled={
              state.isBusy ||
              (!state.isActive && (!state.configValidation.valid || !state.bridgeAvailable))
            }
            onClick={() => void handleToggleConnection()}
            className="h-9 px-4 gap-1.5 shrink-0"
          >
            {state.isBusy ? (
              <Loader2 size={14} className="animate-spin" />
            ) : state.isActive ? (
              <Square size={13} />
            ) : (
              <Play size={13} />
            )}
            <span>{connectButtonLabel}</span>
          </Button>
        </div>

        {/* Inline error or unavailable hint */}
        {!state.bridgeAvailable && (
          <p className="text-xs text-amber-600 dark:text-amber-400">
            {t('socketDebugger.error.bridgeUnavailable')}
          </p>
        )}
        {state.lastError && (
          <p className="text-xs text-destructive font-mono">{state.lastError}</p>
        )}
      </div>

      {/* TCP Server Connected Clients Bar */}
      {state.protocol === 'tcp-server' && state.isActive && (
        <div className="shrink-0 flex flex-wrap items-center gap-2 border-b border-border/50 bg-muted/30 px-4 py-1.5 text-xs">
          <div className="flex items-center gap-1.5 text-muted-foreground">
            <Users size={13} />
            <span>
              {t('socketDebugger.clients.count', { count: state.connectedClients.length })}
            </span>
          </div>
          <div className="flex items-center gap-2 ml-2">
            <span className="text-muted-foreground">{t('socketDebugger.clients.target')}:</span>
            <Select value={state.selectedClientId} onValueChange={state.setSelectedClientId}>
              <SelectTrigger className="h-7 min-w-[200px] text-xs font-mono bg-background">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">
                  {t('socketDebugger.clients.all', { count: state.connectedClients.length })}
                </SelectItem>
                {state.connectedClients.map((client) => (
                  <SelectItem key={client.clientId} value={client.clientId}>
                    {client.clientId} ({client.peer})
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>
      )}

      {/* Log Toolbar */}
      <div className="shrink-0 flex flex-wrap items-center justify-between gap-2 border-b border-border/40 px-4 py-1.5 bg-background">
        <div className="flex items-center gap-3 text-xs text-muted-foreground">
          <span>{t('socketDebugger.log.count', { count: state.logs.length })}</span>
          <span className="font-mono text-[11px]">
            TX {formatByteCount(state.txBytes)}
          </span>
          <span className="font-mono text-[11px]">
            RX {formatByteCount(state.rxBytes)}
          </span>
        </div>

        <div className="flex items-center gap-3">
          {/* View mode toggle: UTF-8 / HEX / Base64 */}
          <div
            className="inline-flex items-center rounded-md bg-muted/70 p-0.5 border border-border/50"
            role="group"
            aria-label={t('socketDebugger.log.viewMode')}
          >
            {FORMAT_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setDisplayFormat(opt.id)}
                className={cn(
                  'rounded px-2 py-0.5 text-[11px] font-medium transition-colors',
                  displayFormat === opt.id
                    ? 'bg-background text-foreground shadow-xs'
                    : 'text-muted-foreground hover:text-foreground',
                )}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <label className="flex items-center gap-1.5 text-xs text-muted-foreground cursor-pointer select-none">
            <Switch
              checked={autoScroll}
              onCheckedChange={setAutoScroll}
              className="scale-75 origin-right"
              aria-label={t('socketDebugger.log.autoScroll')}
            />
            <span>{t('socketDebugger.log.autoScroll')}</span>
          </label>

          <Button
            variant="ghost"
            size="sm"
            className="h-7 px-2 text-xs text-muted-foreground hover:text-foreground"
            disabled={state.logs.length === 0}
            onClick={state.clearLogs}
          >
            <Trash2 size={12} className="mr-1" />
            {t('socketDebugger.log.clear')}
          </Button>
        </div>
      </div>

      {/* Main Message Log Feed */}
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-2 space-y-1.5">
        {state.logs.length === 0 ? (
          <div className="flex h-full min-h-[160px] flex-col items-center justify-center text-center text-muted-foreground gap-2">
            <Radio size={28} className="opacity-30" />
            <p className="text-sm font-medium text-foreground/80">
              {t('socketDebugger.log.emptyTitle')}
            </p>
            <p className="text-xs max-w-sm">
              {t('socketDebugger.log.emptyDesc')}
            </p>
          </div>
        ) : (
          state.logs.map((entry) => {
            const isSys = entry.direction === 'sys';
            const isTx = entry.direction === 'tx';
            const formatted = isSys
              ? entry.text ?? ''
              : formatBytes(entry.base64Data, displayFormat);

            return (
              <div
                key={entry.id}
                className={cn(
                  'group rounded-md border px-2.5 py-1.5 transition-colors',
                  isSys
                    ? 'border-border/40 bg-muted/30'
                    : isTx
                      ? 'border-sky-500/20 bg-sky-500/5'
                      : 'border-emerald-500/20 bg-emerald-500/5',
                )}
              >
                <div className="flex items-center gap-2 text-[11px] mb-1">
                  <Badge
                    variant="outline"
                    className={cn(
                      'px-1.5 py-0 text-[10px] font-mono uppercase font-semibold',
                      isSys
                        ? 'border-border/60 text-muted-foreground'
                        : isTx
                          ? 'border-sky-500/40 bg-sky-500/15 text-sky-600 dark:text-sky-400'
                          : 'border-emerald-500/40 bg-emerald-500/15 text-emerald-600 dark:text-emerald-400',
                    )}
                  >
                    {entry.direction}
                  </Badge>
                  <span className="font-mono text-muted-foreground">
                    {formatTimestamp(entry.timestamp)}
                  </span>
                  {entry.clientId && (
                    <span className="font-mono text-foreground/80 bg-muted px-1.5 rounded">
                      {entry.clientId}
                    </span>
                  )}
                  {entry.peer && (
                    <span className="font-mono text-muted-foreground truncate">
                      {entry.peer}
                    </span>
                  )}
                  {!isSys && (
                    <span className="font-mono text-muted-foreground/80">
                      {formatByteCount(entry.byteLength)}
                    </span>
                  )}
                  {entry.isBinary && (
                    <Badge variant="secondary" className="px-1 py-0 text-[10px] font-mono">
                      BIN
                    </Badge>
                  )}
                  <div className="flex-1" />
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-5 w-5 opacity-0 group-hover:opacity-100 text-muted-foreground hover:text-foreground"
                    aria-label={t('socketDebugger.log.copy')}
                    onClick={() => void handleCopyEntry(entry)}
                  >
                    {copiedEntryId === entry.id ? <Check size={11} /> : <Copy size={11} />}
                  </Button>
                </div>
                <pre className="whitespace-pre-wrap break-all font-mono text-xs leading-relaxed text-foreground select-text">
                  {formatted || (isSys ? '' : t('socketDebugger.log.emptyPayload'))}
                </pre>
              </div>
            );
          })
        )}
        <div ref={logBottomRef} />
      </div>

      {/* Composer Bar */}
      <div className="shrink-0 border-t border-border/60 bg-secondary/20 px-4 py-2.5 space-y-2">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          {/* Payload Format */}
          <div className="flex items-center gap-1.5">
            <span className="text-muted-foreground">{t('socketDebugger.composer.format')}:</span>
            <div className="inline-flex items-center rounded-md bg-muted/70 p-0.5 border border-border/50">
              {FORMAT_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => {
                    state.setPayloadFormat(opt.id);
                    setSendError(null);
                  }}
                  className={cn(
                    'rounded px-2 py-0.5 text-[11px] font-medium transition-colors',
                    state.payloadFormat === opt.id
                      ? 'bg-background text-foreground shadow-xs'
                      : 'text-muted-foreground hover:text-foreground',
                  )}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          {/* Line Ending */}
          <div className="flex items-center gap-1.5">
            <span className="text-muted-foreground">{t('socketDebugger.composer.lineEnding')}:</span>
            <Select
              value={state.lineEnding}
              onValueChange={(value) => state.setLineEnding(value as SocketLineEnding)}
            >
              <SelectTrigger className="h-7 w-28 text-xs bg-background">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {LINE_ENDING_OPTIONS.map((opt) => (
                  <SelectItem key={opt.id} value={opt.id}>
                    {t(opt.labelKey)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {/* UDP per-send target override */}
          {state.protocol === 'udp' && (
            <div className="flex items-center gap-1.5">
              <span className="text-muted-foreground">
                {t('socketDebugger.composer.udpOverride')}:
              </span>
              <Input
                value={state.udpTargetHost}
                onChange={(e) => state.setUdpTargetHost(e.target.value)}
                placeholder={state.host || '127.0.0.1'}
                className="h-7 w-32 font-mono text-xs bg-background"
                aria-label={t('socketDebugger.field.targetHost')}
              />
              <Input
                value={state.udpTargetPortText}
                onChange={(e) => state.setUdpTargetPortText(e.target.value)}
                placeholder={state.portText || '8080'}
                className="h-7 w-20 font-mono text-xs bg-background"
                aria-label={t('socketDebugger.field.targetPort')}
              />
            </div>
          )}

          <div className="flex-1" />
          <span className="text-[11px] text-muted-foreground hidden sm:inline">
            {t('socketDebugger.composer.shortcutHint')}
          </span>
        </div>

        <div className="flex items-end gap-2">
          <div className="flex-1 space-y-1">
            <Textarea
              value={composerInput}
              onChange={(e) => {
                setComposerInput(e.target.value);
                if (sendError) setSendError(null);
              }}
              onKeyDown={handleComposerKeyDown}
              placeholder={payloadPlaceholder}
              rows={2}
              className="min-h-[60px] max-h-36 resize-y font-mono text-xs bg-background"
            />
            {sendError && (
              <p className="text-xs text-destructive font-mono">{sendError}</p>
            )}
          </div>
          <Button
            size="sm"
            disabled={!state.isActive}
            onClick={() => void handleSend()}
            className="h-10 px-4 gap-1.5 shrink-0"
          >
            <Send size={13} />
            <span>{t('socketDebugger.action.send')}</span>
          </Button>
        </div>
      </div>
    </div>
  );
};

export default SocketDebuggerView;
