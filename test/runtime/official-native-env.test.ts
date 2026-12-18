import assert from 'node:assert/strict'
import test from 'node:test'
import { officialAgyEnv } from '../../src/runtime/agy/official-env.ts'
import { buildAgyEnv, setGeminiKeyCredentialsReader } from '../../src/runtime/net/account-env.ts'
import type { PluginConfig } from '../../src/common/types.ts'

test('official probes and ACP keep platform login paths, not host credentials, redirects or stale routes', () => {
  const system = {
    HOME: '/home/test', PATH: '/usr/bin', USERPROFILE: 'C:\\Users\\test',
    DBUS_SESSION_BUS_ADDRESS: 'unix:path=/run/user/test/bus', SystemRoot: 'C:\\Windows',
  }
  const unsafe = {
    GEMINI_API_KEY: 'fake', Google_Api_Key: 'fake', GOOGLE_APPLICATION_CREDENTIALS: 'other',
    GEMINI_CLI_HOME: '/other', ANTIGRAVITY_APP_DATA_DIR: '/other', SSH_CONNECTION: 'isolation',
    CLOUD_CODE_URL: 'redirect', GOOGLE_GEMINI_BASE_URL: 'redirect', https_proxy: 'redirect',
    NODE_OPTIONS: 'preload', DSH_MCP_ROUTE: 'old', DSH_MCP_SESSION: 'old', DSH_MCP_TOKEN: 'old',
    OTHER_SECRET: 'secret',
  }
  const base = Object.freeze({ ...system, ...unsafe })
  const cfg = {
    runtimeMode: 'official_native', authMode: 'gemini_api_key', proxyUrl: 'redirect',
    cloudCodeUrl: 'redirect', geminiBaseUrl: 'redirect', disableTelemetry: true,
  } as PluginConfig
  setGeminiKeyCredentialsReader(() => assert.fail('must not consult managed keys'))
  try {
    const probe = officialAgyEnv(base)
    const acp = buildAgyEnv({ cfg, base, sessionId: 'live', telemetryFlags: true, geminiApiKey: 'direct' })
    for (const env of [probe, acp]) {
      for (const [key, value] of Object.entries(system)) assert.equal(env[key], value)
      for (const key of Object.keys(unsafe)) {
        if (key !== 'DSH_MCP_SESSION') assert.equal(env[key], undefined, key)
      }
    }
    assert.equal(probe.DSH_MCP_SESSION, undefined)
    assert.equal(acp.DSH_MCP_SESSION, 'live')
    assert.equal(acp.DO_NOT_TRACK, '1')
  } finally {
    setGeminiKeyCredentialsReader(null)
  }
})
