import type { Engine } from '../../shared/engine.ts'
import { analytics } from './analytics.ts'
import { factCheck, funnel } from './funnel.ts'
import { buy, exit, liquidationValue, mark, sell } from './paper.ts'
import { risk } from './risk.ts'
import { scoreCandidate } from './score.ts'
import { STRATEGIES } from './strategies.ts'
import { enrich, fetchPrices, fetchUniverse } from './universe.ts'

export const engine: Engine = {
  strategies: STRATEGIES,
  fetchUniverse,
  enrich,
  fetchPrices,
  score: scoreCandidate,
  funnel,
  factCheck,
  risk,
  buy,
  mark,
  exit,
  sell,
  liquidationValue,
  analytics,
}
