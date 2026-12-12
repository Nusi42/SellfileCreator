import { test } from 'node:test'
import assert from 'node:assert/strict'
import { HOST_CHAMPION_ICONS_REPLY, parseHostChampionIcons } from '../../src/lib/hostChampionIcons.js'

// ── Why this test exists ──────────────────────────────────────────────────────
// A host page's reply becomes image sources in the creator. Only the reply shape is
// accepted, and only positive integer hero ids with http(s) or inline image URLs, so a
// stray or hostile message cannot put anything else into an <img src>.

test('a host reply becomes hero id → URL pairs', () => {
  const icons = parseHostChampionIcons({
    type: HOST_CHAMPION_ICONS_REPLY,
    icons: { 10: 'http://tauri.localhost/assets/10-abc.webp', 20: 'data:image/webp;base64,AAAA' },
  })
  assert.deepEqual([...(icons ?? [])], [
    [10, 'http://tauri.localhost/assets/10-abc.webp'],
    [20, 'data:image/webp;base64,AAAA'],
  ])
})

test('anything else is no reply, and bad entries are dropped', () => {
  assert.equal(parseHostChampionIcons(null), null)
  assert.equal(parseHostChampionIcons({ type: 'other', icons: {} }), null)
  assert.equal(parseHostChampionIcons({ type: HOST_CHAMPION_ICONS_REPLY }), null)
  const icons = parseHostChampionIcons({
    type: HOST_CHAMPION_ICONS_REPLY,
    icons: { 0: 'http://x/a.webp', '-5': 'http://x/b.webp', abc: 'http://x/c.webp', 7: 'javascript:alert(1)', 8: '/relative.webp', 9: 42 },
  })
  assert.equal(icons?.size, 0)
})
