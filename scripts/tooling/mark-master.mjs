#!/usr/bin/env node
/**
 * mark-master — marks the checkout it runs in as the publishing checkout
 * (`sfc.checkoutRole = master` in its local git config) and points core.hooksPath at the
 * tracked hooks, so its pre-push hook limits it to publishing `main` and release tags
 * (docs/technical/publishing.md). Idempotent.
 *
 *   node scripts/tooling/mark-master.mjs
 */
import { HOOKS_PATH, ROLE_KEY, checkoutRoot, markMaster } from './lib/checkout-role.mjs'

const root = checkoutRoot()
markMaster(root)
console.log(`[checkout-role] ${root}: ${ROLE_KEY} = master, core.hooksPath = ${HOOKS_PATH}`)
