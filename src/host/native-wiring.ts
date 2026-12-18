import type { Context } from '@deepseek-ai/cordis'
import { join } from 'node:path'
import { registerNativeRoutes, type WebServerLike } from '../transport/http/router.ts'
import { agyNotInstalledMessage } from '../provider/call-context.ts'
import { stopAgyReaper } from '../runtime/agy/reaper.ts'
import { observeBridgeAssemblies } from './bridge-steps.ts'
import { err, ok } from './commands/shared.ts'
import { teardownBridgeState } from './mcp-bridge.ts'
import { createNativeHostServices, type NativeHostServices } from './native-services.ts'
import { createAdapterSync, mountHostTools, mountMcpBridgeController } from './plugin-wiring.ts'

function nativeCommands(ctx: Context, services: NativeHostServices) {
  // Consume rejected /agy import and /agy auth-code locally, without recording or forwarding their payload.
  ctx.commands.register({
    name: 'agy', description: 'Official Antigravity ACP', recordInput: false, input: { hint: '<status|models|help>' },
    handler: async ({ rawInput }) => {
      switch (rawInput.trim()) {
        case 'models': {
          if (!services.getConfig().enabled || !services.bin()) return err('Official agy CLI unavailable')
          const catalog = await services.catalog.forceRefreshAndNotify()
          return catalog.lastError ? err('Check your official CLI login: agy acp --login') : ok(catalog.models.map(m => m.id).join('\n'))
        }
        case 'status': case 'help': case '':
          return ok(`official_native · ACP · ${services.bin() ? 'agy' : 'CLI not found'}\nLogin: agy acp --login\n/agy models`)
        default: return err('Not available in official_native mode. Use /agy status or /agy models.')
      }
    },
  })
}

export function applyNative(ctx: Context, entry: Record<string, unknown>, hostDir: string): void {
  const s = createNativeHostServices(ctx, entry)
  s.hostDir = hostDir
  let disposed = false
  const { getConfig, status, bridgeState } = s
  observeBridgeAssemblies(ctx, s.bridgeSteps, () => getConfig().enabled && getConfig().mcpBridge)
  const syncAdapter = createAdapterSync(ctx, s)
  syncAdapter()
  const tools = mountHostTools(ctx, s, () => disposed)
  const bridge = mountMcpBridgeController(ctx, s, join(hostDir, 'bridge.mjs'), () => disposed)
  nativeCommands(ctx, s)
  const probe = async () => {
    if (disposed || !getConfig().enabled) return
    if (!s.bin()) { status.dormantReason = agyNotInstalledMessage(getConfig()); return }
    status.dormantReason = null
    if (!getConfig().bootProbeEnabled) return
    const version = await s.resolveVersion()
    if (disposed || !getConfig().enabled) return
    s.catalog.syncAgyVersion(version)
    await s.catalog.refreshIfNeeded()
  }
  const refresh = () => { void probe().catch(() => s.log('Official CLI discovery failed; check agy acp --login', 'warn')) }
  refresh()
  s.onConfigWritten = key => {
    if (disposed || key === 'runtimeMode') return
    if (key === 'enabled') { syncAdapter(); tools.syncTools(); refresh() }
    bridge.syncMcpBridge()
    bridgeState.bridge?.noteToolsChanged()
  }
  ctx.inject(['webServer'], sub => {
    const webServer = sub.get('webServer') as WebServerLike | undefined
    if (!webServer) return
    s.webServerPort.current = webServer.port
    return registerNativeRoutes(webServer, s)
  })
  ctx.effect(() => () => {
    disposed = true
    s.backgroundWakeup.dispose()
    s.acpPool.dispose()
    tools.disposeTools()
    void teardownBridgeState(bridgeState)
    stopAgyReaper()
  })
}
