import { test, expect, type Page } from './fixtures'
import { APP_GOTO_OPTIONS, prepareApp } from './app-init'
import { PLAYWRIGHT_TIMEOUTS } from './timeouts'
import { warmupAppShell } from './app-warmup'
import { dismissBlockingDialogs } from './dialog-helpers'

/**
 * Safeguard substat chips: left-click = wanted, right-click = must not have, the same click again
 * clears. Checked on one safeguard and with several selected, where both lists are patched.
 */

const safeguardChip = (page: Page, index: number) => page.locator(`[data-safeguard-chip-index="${index}"]`)
// Substat chips carry their stat id as the button value; main-stat chips sit in another group.
const substatChip = (page: Page, name: string) => page
  .locator('[data-testid="safeguard-substats"]')
  .getByRole('button', { name, exact: true })

test.beforeAll(async ({ browser }) => {
  test.setTimeout(PLAYWRIGHT_TIMEOUTS.testLong)
  await warmupAppShell(browser)
})

test.beforeEach(async ({ page }) => {
  test.setTimeout(PLAYWRIGHT_TIMEOUTS.testLong)
  await prepareApp(page)
  await page.goto('/', APP_GOTO_OPTIONS)
  await expect(page.getByRole('button', { name: 'Recipe Builder' })).toBeVisible({ timeout: PLAYWRIGHT_TIMEOUTS.expectLong })
  await dismissBlockingDialogs(page)
  await page.getByRole('button', { name: 'Safeguard Builder' }).click()
  // Two safeguards: the first test's subject and the multi-edit partner.
  for (let i = 0; i < 2; i += 1) {
    await page.getByRole('button', { name: /Add Safeguard|Insert as safeguard/i }).first().click()
    await expect(page.locator('[data-safeguard-chip="true"]')).toHaveCount(i + 1, { timeout: PLAYWRIGHT_TIMEOUTS.expectDefault })
  }
})

test('right-click forbids a substat, left-click wants it, the same click clears', async ({ page }) => {
  await safeguardChip(page, 0).click()
  const spd = substatChip(page, 'SPD')
  await spd.click({ button: 'right' })
  await expect(spd).toHaveAttribute('data-excluded', 'true')
  // Wanting it lifts the ban.
  await spd.click()
  await expect(spd).not.toHaveAttribute('data-excluded', 'true')
  await expect(spd).toHaveAttribute('aria-pressed', 'true')
  await spd.click()
  await expect(spd).toHaveAttribute('aria-pressed', 'false')
  // Right-click twice ends where it began.
  await spd.click({ button: 'right' })
  await spd.click({ button: 'right' })
  await expect(spd).toHaveAttribute('aria-pressed', 'false')
})

test('several selected safeguards show a mixed ban and take one together', async ({ page }) => {
  const spd = substatChip(page, 'SPD')
  // First safeguard wants SPD, second forbids it.
  await safeguardChip(page, 0).click()
  await spd.click()
  await expect(spd).toHaveAttribute('aria-pressed', 'true')
  // Edits stay in the builder until they are applied.
  await page.getByRole('button', { name: 'Apply as Safeguard #1' }).click()
  await safeguardChip(page, 1).click()
  await expect(spd).toHaveAttribute('aria-pressed', 'false')
  await spd.click({ button: 'right' })
  await expect(spd).toHaveAttribute('data-excluded', 'true')
  await page.getByRole('button', { name: 'Apply as Safeguard #2' }).click()
  await safeguardChip(page, 0).click({ modifiers: ['Control'] })
  await expect(spd).toHaveAttribute('data-mixed', 'true')
  // One right-click forbids it in both and un-wants it in the first.
  await spd.click({ button: 'right' })
  await expect(spd).toHaveAttribute('data-excluded', 'true')
  await expect(spd).not.toHaveAttribute('data-mixed', 'true')
  // Applied, each safeguard holds the ban on its own.
  await page.getByRole('button', { name: 'Apply to 2 Safeguards' }).click()
  await safeguardChip(page, 0).click()
  await expect(spd).toHaveAttribute('data-excluded', 'true')
})

test('the clear button empties the substats of every selected safeguard', async ({ page }) => {
  const spd = substatChip(page, 'SPD')
  const acc = substatChip(page, 'ACC')
  // Only the second safeguard has substats, so the clear button must look past the focused one.
  // Adding a safeguard leaves it selected, so pick the other one first or the click deselects it.
  await safeguardChip(page, 0).click()
  await safeguardChip(page, 1).click()
  await spd.click()
  await acc.click({ button: 'right' })
  await page.getByRole('button', { name: 'Apply as Safeguard #2' }).click()
  await safeguardChip(page, 0).click({ modifiers: ['Control'] })
  await expect(spd).toHaveAttribute('data-mixed', 'true')
  const clear = page.getByRole('button', { name: 'Clear', exact: true })
  await clear.click()
  // The staged state shows at once and leaves nothing to clear.
  await expect(spd).not.toHaveAttribute('data-mixed', 'true')
  await expect(clear).toHaveCount(0)
  await page.getByRole('button', { name: 'Apply to 2 Safeguards' }).click()
  // Applied, the second safeguard wants and forbids nothing any more.
  await safeguardChip(page, 1).click()
  await expect(spd).toHaveAttribute('aria-pressed', 'false')
  await expect(acc).not.toHaveAttribute('data-excluded', 'true')
})
