import path from 'node:path'
import os from 'node:os'
import { fileURLToPath } from 'node:url'

// Each host installs the helper under <its own root>/plugins/musicbridge.
// A source checkout has no host. Keep the original developer/test layout there.
export function hostRoot(dir) {
  const parent = path.dirname(dir)
  if (path.basename(parent) === 'plugins') return path.dirname(parent)
  return process.platform === 'darwin'
    ? path.join(os.homedir(), 'Library/Application Support/YesPlayMusic')
    : process.platform === 'win32'
      ? path.join(process.env.APPDATA || os.homedir(), 'YesPlayMusic')
      : path.join(
          process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local/share'),
          'YesPlayMusic',
        )
}
export const dataRoot = hostRoot(path.dirname(fileURLToPath(import.meta.url)))
export const legacyRoot =
  path.basename(dataRoot) === 'YesPlayMusic-go'
    ? path.join(path.dirname(dataRoot), 'YesPlayMusic')
    : null
export const store = path.join(dataRoot, 'plugin-data', 'musicbridge', 'files', 'sora')
