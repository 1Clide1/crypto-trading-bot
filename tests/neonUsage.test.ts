import { describe, expect, it } from 'vitest'
import { parseAgyUsage } from '../tools/neonUsage.ts'

describe('neonUsage', () => {
  it('reads Gemini Models buckets from command.data.groups[] and drops every other field', () => {
    const sample = JSON.stringify({
      account: { email: 'private-user@example.com', plan: 'Pro', token: 'secret-token-123' },
      command: {
        name: 'usage',
        data: {
          groups: [
            {
              name: 'Other Models',
              buckets: [
                { window: '5h', remaining_fraction: 0.5, reset_time: '2027-01-02T10:00:00Z' },
              ],
            },
            {
              name: 'Gemini Models',
              buckets: [
                {
                  window: '5h',
                  remaining_fraction: 0.83,
                  reset_time: '2027-01-02T10:55:00Z',
                  extra_field: 'must-not-appear',
                },
                {
                  window: 'weekly',
                  remaining_fraction: 0.951,
                  reset_time: '2027-01-09T05:55:00Z',
                },
              ],
            },
          ],
        },
      },
    })

    const report = parseAgyUsage(sample, '2027-01-02T06:13:00.000Z')
    expect(report).toEqual({
      readAt: '2027-01-02T06:13:00.000Z',
      available: true,
      windows: [
        { window: '5h', usedPct: 17, resetsAt: '2027-01-02T10:55:00Z' },
        { window: 'weekly', usedPct: 4.9, resetsAt: '2027-01-09T05:55:00Z' },
      ],
      note: null,
    })
    const text = JSON.stringify(report)
    expect(text).not.toContain('private-user@example.com')
    expect(text).not.toContain('secret-token-123')
    expect(text).not.toContain('must-not-appear')
    expect(text).not.toContain('Other Models')
  })

  it('keeps missing values as null and reports unavailable when Gemini Models is absent', () => {
    const missing = parseAgyUsage(
      JSON.stringify({
        command: {
          data: {
            groups: [{ name: 'Gemini Models', buckets: [{ window: '5h' }] }],
          },
        },
      }),
      '2027-01-02T06:13:00.000Z',
    )
    expect(missing.available).toBe(true)
    expect(missing.windows).toEqual([{ window: '5h', usedPct: null, resetsAt: null }])

    const empty = parseAgyUsage('{"command":{"data":{"groups":[]}}}', '2027-01-02T06:13:00.000Z')
    expect(empty.available).toBe(false)
    expect(empty.windows).toEqual([])
  })
})
