// Results one session reads and the others reuse, in ~/.claude/usage-pane/shared-*.json.
import type { EngineInterface } from 'claude-code'

import { claudeHome } from './scanner.js'

// A bump drops what an older version stored.
const SHARED_VERSION = 1

export type Shared<T> = { version: number; key: string; at: number; value: T }

// This session's own results, for when the file cannot be written.
const own = new Map<string, Shared<unknown>>()

// Short file name for any key; the key itself is stored and compared.
function hash(text: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193)

  return (h >>> 0).toString(16)
}

function fileName(kind: string, key: string): string {
  return `shared-${kind}-${hash(key)}.json`
}

function parse<T>(text: string): Shared<T> | null {
  try { return JSON.parse(text) as Shared<T> } catch { return null }
}

export async function readShared<T>($: EngineInterface, kind: string, key: string): Promise<Shared<T> | null> {
  const name = fileName(kind, key)
  const mine = (own.get(name) ?? null) as Shared<T> | null
  const saved = parse<T>(await $.fs.read(`${claudeHome($)}/usage-pane/${name}`).catch(() => ''))
  const isUsable = saved?.version === SHARED_VERSION && saved.key === key && saved.at <= (await $.clock.now())

  return isUsable && (mine?.key !== key || saved.at > mine.at) ? saved : mine?.key === key ? mine : null
}

export async function writeShared<T>($: EngineInterface, kind: string, key: string, at: number, value: T): Promise<void> {
  const name = fileName(kind, key)
  const entry: Shared<T> = { version: SHARED_VERSION, key, at, value }
  own.set(name, entry)
  if (claudeHome($)) await $.fs.write(`${claudeHome($)}/usage-pane/${name}`, JSON.stringify(entry)).catch(() => {})
}
