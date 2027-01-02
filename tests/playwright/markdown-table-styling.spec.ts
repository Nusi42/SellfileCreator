/**
 * markdown-table-styling.spec.ts
 *
 * The markdown library ships fixed table colours; the app overrides them so tables follow
 * the active theme. Those overrides depend on the library's class names and table markup,
 * so a library update could silently switch them off. This spec checks the rendered result
 * on all three surfaces that show markdown: Help, the note view and the note editor preview.
 */
import type { Locator, Page } from '@playwright/test'
import { test, expect } from './fixtures'
import { APP_GOTO_OPTIONS, prepareApp } from './app-init'
import { PLAYWRIGHT_TIMEOUTS } from './timeouts'
import { warmupAppShell } from './app-warmup'
import { dismissBlockingDialogs, HELP_DIALOG_ARIA_LABEL } from './dialog-helpers'
import { NOTE_TOGGLE_SELECTOR, SFC_LOAD_INPUT_SELECTOR } from './ui-selectors'
import { THEME_MODE_KEY } from '../../src/lib/constants'
import { TINT } from '../../src/lib/colorTints'

// Two body rows: the first is a plain row, the second a zebra row.
const TABLE_LINES = ['| Slot | Stat |', '| --- | --- |', '| Boots | SPD |', '| Ring | HP |']

// What each table part must look like, as theme expressions the browser resolves per scheme.
const EXPECTED = {
  rowBg: 'var(--mui-palette-background-paper)',
  zebraBg: TINT.neutralRowZebra,
  headerBg: TINT.neutralHeaderBg,
  cellText: 'var(--mui-palette-text-primary)',
  headerText: 'var(--mui-palette-text-primary)',
  cellBorder: 'var(--mui-palette-divider)',
  headerBorder: 'var(--mui-palette-divider)',
  rowBorder: 'var(--mui-palette-divider)',
}

/** Compare the rendered table colours with the theme's own, resolved in the same place. */
async function expectThemedTable(table: Locator): Promise<void> {
  await expect(table).toBeVisible({ timeout: PLAYWRIGHT_TIMEOUTS.expectLong })
  const { actual, expected } = await table.evaluate((root, expressions) => {
    // Every part must exist: a markup change in the library should fail here, not pass unseen.
    const style = (selector: string): CSSStyleDeclaration => {
      const element = root.querySelector(selector)
      if (!element) throw new Error(`markdown table has no "${selector}"`)
      return getComputedStyle(element)
    }
    // A throwaway sibling turns each theme expression into the browser's computed colour.
    const probe = document.createElement('div')
    root.parentElement!.append(probe)
    const resolved = Object.fromEntries(Object.entries(expressions).map(([part, value]) => {
      probe.style.backgroundColor = ''
      probe.style.backgroundColor = value
      return [part, getComputedStyle(probe).backgroundColor]
    }))
    probe.remove()
    return {
      actual: {
        rowBg: style('tbody tr:nth-child(1)').backgroundColor,
        zebraBg: style('tbody tr:nth-child(2)').backgroundColor,
        headerBg: style('thead th').backgroundColor,
        cellText: style('tbody td').color,
        headerText: style('thead th').color,
        cellBorder: style('tbody td').borderBottomColor,
        headerBorder: style('thead th').borderBottomColor,
        rowBorder: style('tbody tr:nth-child(1)').borderTopColor,
      },
      expected: resolved,
    }
  }, EXPECTED)
  expect(actual).toEqual(expected)
}

/** Boot the app in one colour scheme. */
async function bootInScheme(page: Page, scheme: 'dark' | 'light'): Promise<void> {
  await prepareApp(page)
  await page.addInitScript(([key, value]) => localStorage.setItem(key, value), [THEME_MODE_KEY, scheme] as const)
  await page.goto('/', APP_GOTO_OPTIONS)
  await expect(page.getByRole('button', { name: 'Recipe Builder' })).toBeVisible({ timeout: PLAYWRIGHT_TIMEOUTS.expectLong })
  // Guards the seed itself: without it both runs would silently test the default scheme.
  await expect(page.locator(`html[data-mui-color-scheme="${scheme}"]`)).toBeAttached()
  await dismissBlockingDialogs(page)
}

test.beforeAll(async ({ browser }) => {
  test.setTimeout(PLAYWRIGHT_TIMEOUTS.testLong)
  await warmupAppShell(browser)
})

for (const scheme of ['dark', 'light'] as const) {
  test.describe(`markdown tables, ${scheme} scheme`, () => {
    test.beforeEach(async ({ page }) => {
      test.setTimeout(PLAYWRIGHT_TIMEOUTS.testLong)
      await bootInScheme(page, scheme)
    })

    test('Help tables use the theme colours', async ({ page }) => {
      await page.getByRole('button', { name: HELP_DIALOG_ARIA_LABEL }).click()
      await expectThemedTable(page.getByRole('dialog').locator('.wmde-markdown table').first())
    })

    test('note view tables use the theme colours', async ({ page }) => {
      // Loading a file that carries a note opens the note dialog in its read-only view.
      await page.locator(SFC_LOAD_INPUT_SELECTOR).first().setInputFiles({
        name: 'note-table.sfc',
        mimeType: 'application/json',
        buffer: Buffer.from(JSON.stringify({ Version: '1.0', Metasets: [], Recipes: [], Note: TABLE_LINES })),
      })
      const dialog = page.getByRole('dialog').first()
      await expectThemedTable(dialog.locator('.wmde-markdown table').first())
      // The editor has its own copy of the styles and its own test below.
      await expect(dialog.locator('.w-md-editor')).toHaveCount(0)
    })

    test('note editor preview tables use the theme colours', async ({ page }) => {
      await page.locator(NOTE_TOGGLE_SELECTOR).click()
      await page.locator('.w-md-editor-text-input').first().fill(TABLE_LINES.join('\n'))
      await expectThemedTable(page.locator('.w-md-editor-preview table').first())
    })
  })
}
