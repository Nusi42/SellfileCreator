/**
 * Champion portraits delivered by the page that frames the creator.
 *
 * A build made for a host application (`SFC_HOST_CHAMP_ICONS=1`, see
 * scripts/vite/gameIconsPlugin.ts) carries no champion portraits. Instead, once it
 * starts inside a frame, it asks its parent window for them and the parent answers
 * with a map of hero id → image URL. The contract (both message shapes) is documented
 * for integrators in userDocs/websocket-jsonrpc.md, "Champion portraits from a host page".
 */

/** Sent by the creator to its parent window: "please send your champion portraits". */
export const HOST_CHAMPION_ICONS_REQUEST = 'sfc.championIcons.request' as const

/** Sent by the parent back to the creator: `{ type, icons: { "<heroId>": "<url>" } }`. */
export const HOST_CHAMPION_ICONS_REPLY = 'sfc.championIcons' as const

/**
 * Read a parent's reply into hero id → URL pairs, or null when the message is not one.
 * Only positive integer ids with absolute http(s) URLs or inline `data:image/` URLs
 * (a bundler inlines small files) are taken, so a stray or malformed message can never
 * put anything else into an image source.
 */
export function parseHostChampionIcons(data: unknown): Map<number, string> | null {
  if (typeof data !== 'object' || data === null) return null
  const { type, icons } = data as { type?: unknown; icons?: unknown }
  if (type !== HOST_CHAMPION_ICONS_REPLY || typeof icons !== 'object' || icons === null) return null
  const out = new Map<number, string>()
  for (const [key, url] of Object.entries(icons)) {
    const id = Number(key)
    if (!Number.isInteger(id) || id <= 0 || typeof url !== 'string' || !/^(https?:\/\/|data:image\/)/i.test(url)) continue
    out.set(id, url)
  }
  return out
}
