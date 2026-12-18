// No managed service is constructed here, even transiently. In particular, the
// ACP process pool is a transport cache, NOT an account pool.
import type { Context } from '@deepseek-ai/cordis'
import { join } from 'node:path'
import { dshHome, stateDir } from '../common/config.ts'
import { Semaphore } from '../common/semaphore.ts'
import { AcpSessionPool } from '../features/acp/index.ts'
import { officialAgyEnv } from '../runtime/agy/official-env.ts'
import type { AgyAdapter } from './adapter.ts'
import { BridgeSteps } from './bridge-steps.ts'
import { collectSessionCwds, readSessionImage, sessionWorkingCwd } from './dsh-session-bridge.ts'
import { createEffortUnsupportedStore } from './effort-unsupported-store.ts'
import type { BridgeRegistryState } from './mcp-bridge.ts'
import { defaultMediaDir, type MediaRefLike } from './media.ts'
import { ModelCatalog } from './models.ts'
import { RunRegistry } from './run-registry.ts'
import { probeProcess } from './runner.ts'
import { createBackgroundWatcher, createCoreHostHelpers, sessionRecordsForHost, type HostServices } from './services.ts'
import { createAgyAdapterForHost, isSessionArchivedInCtx, safeCtxGet } from './services-wiring.ts'
import { SessionStore } from './sessions.ts'
import type { AskHooksRegistryState } from './user-questions-bridge.ts'

export function createNativeHostServices(ctx: Context, entry: Record<string, unknown>) {
  const core = createCoreHostHelpers(ctx, entry, () => bridgeState.bridge?.noteToolsChanged(), 'official_native')
  const { getConfig, log, bin, version, resolveVersion, notifyPicker, state } = core
  const nativeDir = () => join(stateDir(), 'official-native')
  const store = new SessionStore(join(nativeDir(), 'sessions.json'))
  const catalog = new ModelCatalog(async signal => {
    const executable = bin()
    if (!executable || !getConfig().enabled) throw new Error('Official agy CLI unavailable')
    const result = await probeProcess(executable, ['models'], 30_000, signal, officialAgyEnv(), getConfig().suppressAgyAutoUpdate)
    if (result.code !== 0) throw new Error('agy models failed; check your official CLI login')
    return { stdout: result.stdout, stderr: result.stderrTail }
  }, getConfig().fallbackModels, getConfig().modelsCacheTtlMs, notifyPicker, { agyVersion: version })
  const { sessionsSvc, appendAcpNotice, appendPluginRecordTo } = sessionRecordsForHost(ctx, log)
  const bridgeState: BridgeRegistryState = { bridge: null, restores: [], log }
  const askBridgeState: AskHooksRegistryState = { server: null, restores: [] }
  const bridgeSteps = new BridgeSteps()
  const runs = new RunRegistry()
  const webServerPort: { current?: number } = {}
  const sessionWorkspace = (sid: string) => sessionWorkingCwd(ctx, sessionsSvc(), sid)
  const acpPool = new AcpSessionPool({ bin, cfg: getConfig, log, isArchived: sid => isSessionArchivedInCtx(ctx, sid) })
  let adapterRef: AgyAdapter | null = null
  const backgroundWakeup = createBackgroundWatcher(ctx, getConfig, log, () => adapterRef, acpPool, appendPluginRecordTo)
  const effort = createEffortUnsupportedStore({ stateDir: nativeDir, notifyPicker, log })
  const rememberEffortUnsupported = (model: string) => {
    if (catalog.advertisedEfforts(model).length === 0) effort.remember(model)
  }
  let checkMirror: ((sid?: string) => boolean) | undefined
  const adapter = createAgyAdapterForHost({
    ctx, getConfig, bin, version, resolveVersion, log, catalog, store, acpPool, backgroundWakeup,
    semaphore: new Semaphore(() => getConfig().maxConcurrent), runs, bridgeSteps, bridgeState, askBridgeState,
    webServerPort, sessionWorkspace, appendAcpNotice, consumeForcedPlanMode: () => false,
    effortUnsupported: effort.read, onEffortUnsupported: rememberEffortUnsupported,
    isMirrorToolAvailable: sid => checkMirror?.(sid) ?? false,
    onRun: info => { state.lastRun = info }, onParser: parser => { state.lastParser = parser },
  })
  adapterRef = adapter
  return {
    ...core, store, runs, catalog, sessionsSvc, adapter, acpPool, backgroundWakeup, sessionWorkspace,
    bridgeState, bridgeSteps, askBridgeState, webServerPort, hostDir: '', readEffortUnsupported: effort.read,
    get lastRun() { return state.lastRun }, get lastParser() { return state.lastParser },
    readSessionImage: (ref: MediaRefLike) => readSessionImage(ctx, dshHome(), ref),
    setMirrorToolCheck: (fn: (sid?: string) => boolean) => { checkMirror = fn },
    mediaDir: () => getConfig().mediaDir || defaultMediaDir(stateDir()),
    activeCwds: () => collectSessionCwds(sessionsSvc(), ctx),
    connection: () => safeCtxGet<NonNullable<ReturnType<HostServices['connection']>>>(ctx, 'connection'),
    mcpToolReport: () => bridgeState.bridge?.toolReport?.() ?? null,
    onConfigWritten: (_key: string, _value: unknown): void => undefined,
  }
}

export type NativeHostServices = ReturnType<typeof createNativeHostServices>
