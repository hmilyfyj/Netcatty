import type { TerminalGroup, TerminalSession } from './models';

type BroadcastSession = Pick<TerminalSession, 'id' | 'workspaceId' | 'groupId' | 'hiddenFromTabs' | 'externalMcpOwned'>;
type BroadcastGroup = Pick<TerminalGroup, 'id' | 'activeSessionId'>;

/** One visible console per top-level terminal tab participates in global input. */
export function resolveGlobalBroadcastSessionIds(
  sessions: readonly BroadcastSession[],
  groups: readonly BroadcastGroup[] = [],
): string[] {
  const activeConsoleByGroup = new Map(groups.map((group) => [group.id, group.activeSessionId]));
  return sessions.filter((session) => (
    !session.workspaceId
    && !session.hiddenFromTabs
    && (!session.groupId || activeConsoleByGroup.get(session.groupId) === session.id)
  )).map((session) => session.id);
}

/**
 * The fail-closed password-prompt heuristic pauses broadcasting while an
 * untrusted prompt is on screen. With the opt-in bypass enabled (SecureCRT
 * "Send commands to all sessions" style), input keeps flowing to peer tabs
 * even during interactive / password prompts.
 */
export function shouldBroadcastDuringSensitivePrompt(input: {
  sensitivePromptActive: boolean;
  broadcastPasswordBypass: boolean;
  sensitivePromptSource?: 'heuristic' | 'explicit';
  alternateScreen?: boolean;
}): boolean {
  return !input.sensitivePromptActive || input.broadcastPasswordBypass;
}

export type ComposeSendTarget = 'all' | 'active';

/**
 * Toolbar broadcast is the keystroke fan-out switch. Turning it on or off
 * resets the compose-bar send target to match. A later compose-bar flip does
 * not move the toolbar switch.
 */
export function composeSendTargetAfterToolbarToggle(toolbarEnabled: boolean): ComposeSendTarget {
  return toolbarEnabled ? 'all' : 'active';
}

export function flipComposeSendTarget(target: ComposeSendTarget): ComposeSendTarget {
  return target === 'all' ? 'active' : 'all';
}

export function resolveTerminalBroadcastTargetIds({
  sessions,
  sourceSessionId,
  globalBroadcastEnabled,
  directTargetSessionIds,
  groups = [],
  includeGlobalPeersWithoutToolbar = false,
}: {
  sessions: readonly BroadcastSession[];
  sourceSessionId: string;
  globalBroadcastEnabled: boolean;
  directTargetSessionIds?: readonly string[];
  groups?: readonly BroadcastGroup[];
  /**
   * Compose-bar "send to all" can target orphan peers while the toolbar
   * (global) broadcast switch stays off. Keystroke fan-out leaves this false.
   */
  includeGlobalPeersWithoutToolbar?: boolean;
}): string[] {
  const sourceSession = sessions.find((session) => session.id === sourceSessionId);
  const peers = sessions.filter((session) => session.externalMcpOwned === sourceSession?.externalMcpOwned);

  if (directTargetSessionIds) {
    const directTargetIds = new Set(directTargetSessionIds);
    return peers.filter((session) => directTargetIds.has(session.id)).map((session) => session.id);
  }

  if (!sourceSession) return [];
  if (sourceSession.workspaceId) {
    return peers
      .filter((session) => (
        session.workspaceId === sourceSession.workspaceId
        && session.id !== sourceSessionId
      ))
      .map((session) => session.id);
  }

  if (sourceSession.hiddenFromTabs) return [];
  if (!globalBroadcastEnabled && !includeGlobalPeersWithoutToolbar) return [];
  const participantIds = resolveGlobalBroadcastSessionIds(peers, groups);
  if (!participantIds.includes(sourceSessionId)) return [];
  return participantIds.filter((id) => id !== sourceSessionId);
}
