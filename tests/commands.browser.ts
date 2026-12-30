import { existsSync } from 'node:fs'
import puppeteer from 'puppeteer-core'
import {
  clickCoin,
  clickTab,
  describePage,
  pointAtOrderButton,
} from '../server/browser/commands.ts'

/** Run with `npm run test:browser`. Needs Chrome; opens no window and visits no site. */
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe'
if (!existsSync(CHROME)) throw new Error('Chrome was not found.')
const POOL = 'So11111111111111111111111111111111111111112'
const PAGE = `<body><script>window.pressed = []; const note = (name) => window.pressed.push(name)</script>
<button onclick="note('Migrated Buy')">Migrated Buy</button>
<button onclick="note('tab')">Migrated 12</button>
<a href="/meme/${POOL}" onclick="event.preventDefault(); note('coin')" style="display:flex">
  <button style="width:100%;height:60px" onclick="event.stopPropagation(); event.preventDefault(); note('QUICK BUY')">Buy 0.1 SOL</button>
  <span>COIN $5M</span>
</a>
<div onclick="note('OVERLAY CONFIRM')" style="position:fixed;inset:0;opacity:0"><button>Confirm</button></div>
<button onclick="note('REAL BUY')">Buy COIN</button></body>`

const browser = await puppeteer.launch({ executablePath: CHROME, headless: true })
const page = await browser.newPage()
await page.setContent(PAGE)
const control = { agents: true }
const hand = { onMove: () => undefined, mayAct: () => control.agents }
const view = await describePage(page)
const results = {
  tabs: view.tabs,
  tab: await clickTab(page, 'Migrated', hand),
  coin: await clickCoin(page, POOL, hand),
  pointed: await pointAtOrderButton(page, 'buy', hand),
}
control.agents = false
const afterTakeover = [await clickTab(page, 'Migrated', hand), await clickCoin(page, POOL, hand)]
const pressed = await page.evaluate(() => (window as unknown as { pressed: string[] }).pressed)
await browser.close()
const passed =
  JSON.stringify(pressed) === '["tab","coin"]' &&
  results.tab &&
  results.coin &&
  results.pointed !== null &&
  afterTakeover.every((acted) => !acted)
console.info(passed ? 'PASS' : 'FAIL', { ...results, afterTakeover, pressed })
process.exit(passed ? 0 : 1)
