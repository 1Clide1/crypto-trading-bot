import { expect, it } from 'vitest'
import { trustedIcon } from '../shared/icons.ts'

it('loads pictures from Jupiter and from nobody else', () => {
  const good = 'https://static.datapi.jup.ag/images/abc?x=1'
  expect(trustedIcon(good)).toBe(good)
  for (const address of [
    ...[null, '', 'picture.png', 'http://static.datapi.jup.ag/a', 'https://evil.example/a.png'],
    ...['https://jup.ag.evil.example/a', 'https://evil-jup.ag/a', 'https://jup.ag@evil.example/a'],
    ...[
      'https://user@jup.ag/a',
      'https://jup.ag:8443/a',
      'javascript:alert(1)',
      'data:image/png,x',
    ],
  ])
    expect(trustedIcon(address)).toBeNull()
})
