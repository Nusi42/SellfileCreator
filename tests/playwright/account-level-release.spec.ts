import { test, expect } from './fixtures'
import { APP_GOTO_OPTIONS, prepareApp } from './app-init'
import { PLAYWRIGHT_TIMEOUTS } from './timeouts'
import { warmupAppShell } from './app-warmup'
import { dismissBlockingDialogs } from './dialog-helpers'
import { expressOverrideRow, selectExpressOverride } from './note-overrides-helpers'

/**
 * The account level unticks when an answer it sets is changed in the dialog: a checkbox it turns
 * off, and a slider. Which answers count is covered for every answer and level by
 * tests/unit/lategame-account-level-release.test.ts; this proves the dialog applies the rule.
 */

const LATEGAME_ANSWER_LABEL = 'I can clear all Normal game modes'

test.beforeAll(async ({ browser }) => {
  test.setTimeout(PLAYWRIGHT_TIMEOUTS.testLong)
  await warmupAppShell(browser)
})

test.beforeEach(async ({ page }) => {
  test.setTimeout(PLAYWRIGHT_TIMEOUTS.testLong)
  await prepareApp(page)
  // The simple view opens the lategame preset's questions by itself, Lategame ticked.
  await page.goto('/?simple', APP_GOTO_OPTIONS)
  await dismissBlockingDialogs(page)
  await expect(expressOverrideRow(page, LATEGAME_ANSWER_LABEL).locator('input'))
    .toBeChecked({ timeout: PLAYWRIGHT_TIMEOUTS.expectLong })
})

test('ticking a box the level leaves off unticks the level', async ({ page }) => {
  await page.getByText('Optional 1 —').first().click()
  await selectExpressOverride(page, 'Keep general 5★ gear')
  await expect(expressOverrideRow(page, 'Keep general 5★ gear').locator('input')).toBeChecked()
  await expect(expressOverrideRow(page, LATEGAME_ANSWER_LABEL).locator('input')).not.toBeChecked()
})

test('moving a slider the level sets unticks the level', async ({ page }) => {
  await page.getByText('Optional 3 —').first().click()
  const slider = page.locator('[role="dialog"] input[type="range"]').first()
  await expect(slider).toHaveValue('12')
  await slider.press('ArrowRight')
  await expect(slider).toHaveValue('13')
  await expect(expressOverrideRow(page, LATEGAME_ANSWER_LABEL).locator('input')).not.toBeChecked()
})
