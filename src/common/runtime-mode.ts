import type { PluginConfig, RuntimeMode } from './types/config.ts'

export function parseRuntimeMode(value: unknown): RuntimeMode {
  if (value === undefined || value === 'managed') return 'managed'
  if (value === 'official_native') return value
  // An explicit typo must not initialize credential services.
  throw new Error('runtimeMode must be managed or official_native')
}

/** Apply after all config layers. Never overwrite the user's saved managed options. */
export function applyRuntimePolicy(cfg: PluginConfig, runtimeMode: RuntimeMode): PluginConfig {
  if (runtimeMode === 'managed') return cfg
  return {
    ...cfg, runtimeMode, transport: 'acp', mcpConfigScope: 'acp', mcpConfigPath: '', hooksConfigPath: '',
    mcpSchemaDoctor: false, extraArgs: [], agySettings: '', cloakSystemPrompt: false,
    agent: '', addDirs: [], suppressAgyAutoUpdate: false,
    cloudCodeUrl: '', geminiBaseUrl: '', proxyUrl: '', credentialOrder: [], authMode: 'google_pool',
    syncAccountCustomizations: false, lowQuotaCooldown: false, useG1Credits: false, autoWarmup: false,
    poolWideCatalog: false, autoFallbackModel: false, poolResetWaitMs: 0, quotaPollIntervalMs: 0,
    orchestratorPlannerModel: '', orchestratorPlannerEffort: '', orchestratorExecutorModel: '', orchestratorExecutorEffort: '',
    imageTool: false, askTool: false, autoTranslate: false, tslEnabled: false, btwEnabled: false,
    showTranslateAction: false, showOrchestration: false, slashCommandsEnabled: false,
    builtInMediaPreviewOnly: true, reapOrphanMcp: false, reapStrayAcp: false,
  }
}
