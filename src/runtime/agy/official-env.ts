import { withAgyQuietEnv } from './env.ts'

// Only inherit platform/session basics, including the desktop Secret Service
// on Linux. Do not copy provider env, proxies, isolated HOME overrides, SSH
// emulation, arbitrary preload flags or another session's MCP credentials.
const platformKeys = new Set([
  'HOME', 'USER', 'LOGNAME', 'SHELL', 'PATH', 'TMPDIR', 'TMP', 'TEMP',
  'LANG', 'LC_ALL', 'LC_CTYPE', 'TZ', 'TERM',
  'USERPROFILE', 'USERNAME', 'HOMEDRIVE', 'HOMEPATH', 'APPDATA', 'LOCALAPPDATA',
  'SYSTEMROOT', 'WINDIR', 'COMSPEC', 'PATHEXT', 'PROGRAMDATA', 'PROGRAMFILES', 'PROGRAMFILES(X86)',
  'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME', 'XDG_RUNTIME_DIR',
  'DBUS_SESSION_BUS_ADDRESS', 'DISPLAY', 'WAYLAND_DISPLAY',
])

/** Shared by official `agy models` and `agy acp`. Stamp live bridge data separately. */
export function officialAgyEnv(source: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const key of Object.keys(source)) {
    if (platformKeys.has(key.toUpperCase())) env[key] = source[key]
  }
  return withAgyQuietEnv(env)
}
