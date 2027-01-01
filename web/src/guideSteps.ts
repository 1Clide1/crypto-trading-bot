import type { DeskSnapshot } from '../../shared/types.ts'
import type { Tab } from './Settings.tsx'

export interface GuideStep {
  id: string
  title: string
  /** What the character says. */
  text: string
  /** What it points at, by the name in data-guide. Missing: it stands in the middle. */
  target?: string
  /** The page of the settings that has to be open. Missing: the main screen. */
  tab?: Tab
}
type Facts = Pick<DeskSnapshot, 'usage' | 'strategies' | 'pool' | 'strategyRecord' | 'settings'>

/** Models that could work right now. */
export const readyModels = ({ usage }: Pick<DeskSnapshot, 'usage'>): number =>
  usage.filter(({ enabled, configured, level }) => enabled && configured && level !== 'stop').length

const money = (usd: number) => `$${Math.round(usd).toLocaleString('en-US')}`

/**
 * The tour of the first start, one thing at a time. It only shows and explains: it never changes a
 * setting, never turns on real money and never asks for a key.
 */
export function guideSteps(desk: Facts): GuideStep[] {
  const ready = readyModels(desk)
  const inCharge = desk.strategies.find(({ id }) => id === desk.pool.strategy)
  const measured = desk.strategyRecord.find(({ strategy }) => strategy === desk.pool.strategy)
  const isGood = (measured?.avgPct ?? 0) > 0 && (measured?.measured ?? 0) >= 20
  return [
    {
      ...{ id: 'hello', title: 'Hello! I am one of your agents' },
      text: 'My friends and I watch new crypto coins all day and trade them with play money. In two minutes you will know your way around.',
    },
    {
      ...{ id: 'pool', title: 'This is your play money', target: 'pool' },
      text: `We start with ${money(desk.settings.poolStartUsd)} that is not real. Here you see what it is worth now. The strategy in charge is just below.`,
    },
    {
      ...{ id: 'feed', title: 'These are the coins', target: 'feed' },
      text: 'The feed shows real coins with real prices, the most promising first. The row on top says what we are doing right now.',
    },
    {
      ...{ id: 'cloud', title: 'First, someone has to think', target: 'cloud' },
      tab: 'Agents and usage',
      text: 'We need an AI model. Have a plan for Claude, Grok or ChatGPT? Pick it, sign in and switch it on. It uses your own plan, and the bars show how much you have used.',
    },
    {
      ...{ id: 'local', title: 'Or use this computer', target: 'local' },
      tab: 'Agents and usage',
      text:
        ready > 0
          ? 'A model can also run right here, free and without a limit. You already have a model that is ready, so this is optional.'
          : 'No plan? A model can also run right here, free and without a limit. Search for the recommended one, download it and choose it. It takes some gigabytes.',
    },
    {
      ...{ id: 'limits', title: 'You set the limits', target: 'trading' },
      tab: 'Trading',
      text: 'How much to risk on one coin, and when to stop for the day. The usual values are careful. No model can change them.',
    },
    {
      ...{ id: 'launchpads', title: 'Where coins come from', target: 'launchpads' },
      tab: 'Launchpads',
      text: 'Coins are made on launchpads. Choose which ones we may buy from, and which we only watch.',
    },
    {
      ...{ id: 'real-money', title: 'Real money stays off', target: 'real-money' },
      tab: 'Real money',
      text: 'It is locked until a strategy has proven itself with play money. Only you can ever turn it on. No agent can do it for you, see your wallet key or ask you for it. You can leave this page empty.',
    },
    {
      ...{ id: 'take-over', title: 'Want to try it yourself?', target: 'take-over' },
      text: 'Press Take over at any time. We stop, and you trade with the same play money. Hand it back when you have had enough.',
    },
    {
      ...{ id: 'go', title: ready > 0 ? 'Ready!' : 'Nearly ready' },
      text:
        ready > 0
          ? `${inCharge?.name ?? 'The best strategy'} goes first${isGood ? ', because it made the most so far' : '. When it does not work, another one takes over by itself'}. Everything is paper money. Have fun watching!`
          : 'No model is ready yet, so nobody trades. We start by ourselves as soon as one is signed in or chosen, under Settings, Agents and usage.',
    },
  ]
}
