import type { Page } from 'puppeteer-core'
import type { Pointer } from '../../shared/types.ts'

const FEED_TABS = ['New Pairs', 'Final Stretch', 'Migrated'] as const
export type FeedTab = (typeof FEED_TABS)[number]

export interface PageView {
  page: 'feed' | 'coin' | 'other'
  tabs: string[]
  coins: { pool: string; text: string }[]
}

interface Spot {
  x: number
  y: number
  width: number
  height: number
}

/** Names come from strangers, so only plain characters reach a model. */
const plain = (text: string) =>
  text
    .replace(/[^\p{L}\p{N}$%.,+\- ]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 110)

export async function describePage(page: Page): Promise<PageView> {
  const seen = await page.evaluate(() => {
    const isVisible = (element: Element) => {
      const { top, bottom, width } = element.getBoundingClientRect()
      return width > 0 && bottom > 0 && top < innerHeight
    }
    const rowText = (link: Element): string => {
      const holds = (element: Element) => element.querySelectorAll('a[href*="/meme/"]').length
      const widen = (element: Element): Element => {
        const parent = element.parentElement
        return parent && holds(parent) <= 1 && parent.textContent.length < 300
          ? widen(parent)
          : element
      }
      return (widen(link) as HTMLElement).innerText
    }
    return {
      path: location.pathname,
      names: [...document.querySelectorAll<HTMLElement>('button, [role=tab]')]
        .filter(isVisible)
        .map((element) => element.innerText.trim()),
      coins: [...document.querySelectorAll('a[href*="/meme/"]')].filter(isVisible).map((link) => ({
        href: link.getAttribute('href') ?? '',
        text: rowText(link),
      })),
    }
  })
  const coins = seen.coins.flatMap(({ href, text }) => {
    const pool = /\/meme\/([1-9A-HJ-NP-Za-km-z]{32,44})/.exec(href)?.[1]
    return pool ? [{ pool, text: plain(text) }] : []
  })
  return {
    page: seen.path.startsWith('/pulse')
      ? 'feed'
      : seen.path.startsWith('/meme/')
        ? 'coin'
        : 'other',
    tabs: FEED_TABS.filter((tab) =>
      seen.names.some((name) => name.replace(/[\s\d()]+$/, '') === tab),
    ),
    coins: [...new Map(coins.map((coin) => [coin.pool, coin])).values()].slice(0, 25),
  }
}

/** What the script needs to know from the window while it acts. */
export interface Hand {
  onMove: (pointer: Pointer) => void
  /** False as soon as the user takes over. */
  mayAct: () => boolean
}

/** Moves the mouse the way a person would, and reports where it is for the in-app view. */
async function glide(page: Page, spot: Spot, { onMove }: Hand) {
  onMove({ x: spot.x / spot.width, y: spot.y / spot.height, at: Date.now() })
  await page.mouse.move(spot.x, spot.y, { steps: 12 })
}

/**
 * Presses one exact element. The mouse only shows where: the press goes to the element itself,
 * not to a position, so an overlay or a button nested inside it can never receive it.
 */
async function press(page: Page, kind: 'coin' | 'tab', name: string, hand: Hand): Promise<boolean> {
  const find = (act: boolean) =>
    page.evaluate(
      (wantedKind, wanted, shouldPress) => {
        const element =
          wantedKind === 'coin'
            ? document.querySelector<HTMLElement>(`a[href*="/meme/${wanted}"]`)
            : [...document.querySelectorAll<HTMLElement>('button, [role=tab]')].find(
                (tab) =>
                  tab.innerText
                    .replace(/[\s\d()]+$/, '')
                    .trim()
                    .toLowerCase() === wanted.toLowerCase(),
              )
        if (!element) return null
        if (shouldPress) element.click()
        else element.scrollIntoView({ block: 'center' })
        const box = element.getBoundingClientRect()
        return {
          x: box.left + Math.min(box.width / 2, 80),
          y: box.top + box.height / 2,
          width: innerWidth,
          height: innerHeight,
        }
      },
      kind,
      name,
      act,
    )
  const spot = await find(false)
  if (!spot) return false
  await glide(page, spot, hand)
  return hand.mayAct() && (await find(true)) !== null
}

export const clickCoin = (page: Page, pool: string, hand: Hand) => press(page, 'coin', pool, hand)
export const clickTab = (page: Page, tab: FeedTab, hand: Hand) => press(page, 'tab', tab, hand)

export async function scrollFeed(page: Page, direction: 'up' | 'down') {
  await page.mouse.wheel({ deltaY: direction === 'down' ? 700 : -700 })
}

/**
 * Finds Axiom's own order button and points at it. It never presses: placing real orders is a
 * separate stage that the user has to ask for.
 */
export async function pointAtOrderButton(
  page: Page,
  side: 'buy' | 'sell',
  hand: Hand,
): Promise<string | null> {
  const found = await page.evaluate((wanted) => {
    const match = [...document.querySelectorAll<HTMLElement>('button')].find((element) => {
      const { width } = element.getBoundingClientRect()
      return width > 0 && new RegExp(`^${wanted}\\b`, 'i').test(element.innerText.trim())
    })
    if (!match) return null
    match.scrollIntoView({ block: 'center' })
    const box = match.getBoundingClientRect()
    return {
      label: match.innerText.trim(),
      x: box.left + box.width / 2,
      y: box.top + box.height / 2,
      width: innerWidth,
      height: innerHeight,
    }
  }, side)
  if (!found) return null
  await glide(page, found, hand)
  return plain(found.label).slice(0, 30)
}
