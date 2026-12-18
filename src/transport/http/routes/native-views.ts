import { EMPTY_SESSION_VIEW } from '../../../common/session-view.ts'
import { isOrchestratorModel } from '../../../common/orchestrator.ts'
import { latestAgyModelOf } from '../../../host/dsh-session-bridge.ts'
import { sanitizeCatalogEntries } from '../../../host/models.ts'
import type { NativeHostServices } from '../../../host/native-services.ts'
import { methodOf, queryParam, runRoute, sendJson, sendJsonWithEtag, type RawRes, type RouteRegistrar } from '../respond.ts'

// Never spread the config, last run or catalog: they can contain managed settings
// or raw diagnostics. Only the in-memory, account-independent catalog is public.
function nativeStatus(services: NativeHostServices) {
  const cfg = services.getConfig()
  const catalog = services.catalog.get()
  const catalogModels = sanitizeCatalogEntries(catalog.models).entries.filter(m => !isOrchestratorModel(m.id))
  return {
    plugin: 'dsh-agy-link',
    runtimeMode: cfg.runtimeMode,
    pendingRuntimeMode: services.getPendingRuntimeMode?.(),
    runtimeModeLocked: services.runtimeModeLocked,
    bin: services.bin(),
    version: services.status.version,
    dormantReason: services.status.dormantReason,
    enabled: cfg.enabled,
    permissionMode: cfg.permissionMode,
    sandbox: cfg.sandbox,
    transport: 'acp',
    mcpBridge: cfg.mcpBridge,
    mcpBridgeScope: cfg.mcpBridgeScope,
    nativeDiscoveryFailed: Boolean(catalog.lastError),
    forwardSystemPrompt: cfg.forwardSystemPrompt,
    nativeSubagents: cfg.nativeSubagents,
    backgroundWakeup: cfg.backgroundWakeup,
    defaultModel: cfg.defaultModel,
    defaultEffort: cfg.defaultEffort,
    selectedModels: cfg.selectedModels,
    hiddenModels: cfg.hiddenModels,
    catalog: { source: catalog.source, count: catalogModels.length, lastError: null },
    catalogModels,
    showHeaderBadge: cfg.showHeaderBadge,
    builtInMediaPreviewOnly: true,
    enhanceMediaLinks: cfg.enhanceMediaLinks,
    showTranslateAction: false,
    showOrchestration: false,
    autoTranslate: false,
    btwEnabled: false,
    tslEnabled: false,
    slashCommandsEnabled: false,
    imageTool: false,
    askTool: false,
  }
}

function nativeSessionView(services: NativeHostServices, sessionId: string) {
  let selected: string | undefined
  if (sessionId) {
    try {
      selected = latestAgyModelOf(services.sessionsSvc()?.get(sessionId))
    } catch {
      // A session may have closed between polls. Use the configured model.
      selected = undefined
    }
  }
  return { ...EMPTY_SESSION_VIEW, model: selected ?? services.getConfig().defaultModel ?? '' }
}

export function registerNativeViews(reg: RouteRegistrar, services: NativeHostServices): void {
  const get = (path: string, view: (req: unknown) => unknown) => reg({
    kind: 'exact', path,
    handler: (req, res) => runRoute(res, async () => {
      if (methodOf(req) !== 'GET') return sendJson(res as RawRes, 405, { error: 'GET only' })
      sendJsonWithEtag(req, res as RawRes, 200, view(req))
    }),
  })
  get('/plugins/agy-link/status', () => nativeStatus(services))
  get('/plugins/agy-link/session-view', req => nativeSessionView(services, queryParam(req, 'session')))
}
