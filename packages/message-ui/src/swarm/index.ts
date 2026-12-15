export {
  extractSessionAnimalName,
  resolveAgentAnimalIdentity,
  RUST_SESSION_ANIMAL_CODEPOINTS,
  type AgentAnimalIdentity,
  type AgentAnimalInput,
} from "./animalIdentity";
export {
  SharedAgentInspector,
  type SharedAgentInspectorProps,
} from "./components/SharedAgentInspector";
export {
  SharedAgentRoster,
  type SharedAgentRosterProps,
} from "./components/SharedAgentRoster";
export {
  SharedChatSwarmDock,
  type SharedChatSwarmDockProps,
} from "./components/SharedChatSwarmDock";
export {
  SharedCoordinationLedger,
  type SharedCoordinationLedgerProps,
} from "./components/SharedCoordinationLedger";
export {
  SharedSpawnWorkerBar,
  type SharedSpawnWorkerBarProps,
} from "./components/SharedSpawnWorkerBar";
export {
  SharedSwarmLaunchpad,
  type SharedSwarmLaunchpadProps,
} from "./components/SharedSwarmLaunchpad";
export {
  SharedSwarmView,
  type SharedSwarmViewProps,
} from "./components/SharedSwarmView";
export {
  SwarmChatTriggerStrip,
  type SwarmChatTriggerStripProps,
} from "./components/SwarmChatTriggerStrip";
export {
  SwarmSelect,
  type SwarmSelectOption,
  type SwarmSelectProps,
} from "./components/SwarmSelect";
export {
  VirtualAgentNode,
  type VirtualAgentNodeProps,
  type VirtualAgentWhisper,
} from "./components/VirtualAgentNode";
export {
  VirtualEdgeLayer,
  type VirtualEdgeDomHandle,
  type VirtualEdgeLayerProps,
} from "./components/VirtualEdgeLayer";
export {
  VirtualSwarmCanvas,
  type VirtualSwarmCanvasProps,
} from "./components/VirtualSwarmCanvas";
export {
  VirtualTalkStream,
  type VirtualTalkStreamProps,
} from "./components/VirtualTalkStream";
export {
  basenameOfPath,
  computeSharedSwarmTelemetry,
  deriveChatSwarmState,
  formatPlanVersion,
  getAgentStateDotClass,
  getAgentStateTextClass,
  getDefaultWorkerName,
  INHERIT_MODEL_VALUE,
  isCoordinatorAgent,
  parseReadFileEntry,
  resolveSwarmControlTarget,
  SWARM_EFFORT_OPTIONS,
  SWARM_STARTER_TEMPLATES,
  SWARM_TEAM_PRESETS,
  SWARM_WORKER_ROLES,
  SWARM_WORKTREE_SCOPES,
  validateSendDmInput,
  validateSpawnWorkerInput,
  type ChatSwarmTurnLike,
  type DerivedChatSwarmState,
} from "./helpers";
export {
  applyNodeOffsetsToLayout,
  computeDynamicEdgePath,
  computeIslandBoundsForNodes,
  computeVirtualSwarmLayout,
  computeVirtualSwarmStructureKey,
  VIRTUAL_NODE_HEIGHT,
  VIRTUAL_NODE_WIDTH,
  VIRTUAL_SUBAGENT_HEIGHT,
  VIRTUAL_SUBAGENT_WIDTH,
  type VirtualEdgeKind,
  type VirtualEdgeLayout,
  type VirtualEdgeStatus,
  type VirtualNodeLayout,
  type VirtualNodeOffset,
  type VirtualSwarmLayout,
  type VirtualWorktreeIsland,
} from "./layout/computeVirtualSwarmLayout";
export {
  canResumeRustStatus,
  canSalvageRustStatus,
  compactSwarmActivityForSync,
  computeAgentFileConflicts,
  computeSwarmActivityDigest,
  computeSwarmRunKey,
  extractSwarmActivityForTurn,
  finalizeSwarmActivityOnTurnEnd,
  formatRustRoleLabel,
  mapRustStatusToSharedAgentState,
  mergeSwarmActivityIntoSharedState,
  normalizeRustBoardEvent,
  normalizeRustSwarmStatus,
  normalizeRustToolIntents,
  type NormalizedRustSwarmResult,
} from "./normalize";
export type {
  SharedSwarmActionResult,
  SharedSwarmAgent,
  SharedSwarmAgentKind,
  SharedSwarmAgentState,
  SharedSwarmBoardKind,
  SharedSwarmBoardMessage,
  SharedSwarmCapabilities,
  SharedSwarmCompactPanel,
  SharedSwarmConflict,
  SharedSwarmLedgerTab,
  SharedSwarmModelOption,
  SharedSwarmPlanProposal,
  SharedSwarmPlanScope,
  SharedSwarmPresetWorkerSpec,
  SharedSwarmSpawnInput,
  SharedSwarmStarterTemplate,
  SharedSwarmState,
  SharedSwarmSummary,
  SharedSwarmTeamPreset,
  SharedSwarmTeamPresetId,
  SharedSwarmTelemetry,
  SharedSwarmTodoItem,
  SharedSwarmTodoStatus,
  SharedSwarmToolIntent,
  SharedSwarmViewMode,
  SharedSwarmWorktree,
  SwarmTabOpenOptions,
} from "./types";
