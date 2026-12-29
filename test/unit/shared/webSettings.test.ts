import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS } from '../../../src/shared/types'
import { mergeWebSettings } from '../../../src/shared/webSettings'

it('accepts whole seconds for the undo toast', () => {
  for (const undoToastSeconds of [1, 5, 60]) {
    expect(mergeWebSettings(DEFAULT_SETTINGS, { undoToastSeconds }).undoToastSeconds).toBe(
      undoToastSeconds
    )
  }
  for (const undoToastSeconds of [0, 1.5, 61]) {
    expect(() => mergeWebSettings(DEFAULT_SETTINGS, { undoToastSeconds })).toThrow(
      'Invalid settings patch.'
    )
  }
})

it('requires at least one distinct supported result view', () => {
  expect(
    mergeWebSettings(DEFAULT_SETTINGS, { enabledResultViews: ['grid'] }).enabledResultViews
  ).toEqual(['grid'])
  for (const invalid of [[], ['grid', 'grid'], ['other']]) {
    expect(() =>
      mergeWebSettings(DEFAULT_SETTINGS, { enabledResultViews: invalid as never })
    ).toThrow()
  }
})

it('accepts the Grid height modes and rejects invalid input', () => {
  for (const gridHeightMode of ['fixed', 'expanded'] as const) {
    expect(mergeWebSettings(DEFAULT_SETTINGS, { gridHeightMode }).gridHeightMode).toBe(
      gridHeightMode
    )
  }
  expect(() => mergeWebSettings(DEFAULT_SETTINGS, { gridHeightMode: 'auto' as never })).toThrow(
    'Invalid settings patch.'
  )
})

it('persists fixed page sizes and both result loading modes', () => {
  for (const queryLimit of [100, 'scroll', 'all'] as const) {
    expect(mergeWebSettings(DEFAULT_SETTINGS, { queryLimit }).queryLimit).toBe(queryLimit)
  }
  expect(() => mergeWebSettings(DEFAULT_SETTINGS, { queryLimit: 2001 })).toThrow(
    'Invalid settings patch.'
  )
})

describe('mergeWebSettings time zones', () => {
  it('accepts the app display time zone', () => {
    expect(
      mergeWebSettings(DEFAULT_SETTINGS, {
        dateTimeZone: 'Asia/Shanghai'
      })
    ).toMatchObject({
      dateTimeZone: 'Asia/Shanghai'
    })
  })

  it('rejects unknown zones and fixed offsets', () => {
    expect(() => mergeWebSettings(DEFAULT_SETTINGS, { dateTimeZone: 'Not/AZone' })).toThrow(
      'Invalid settings patch.'
    )
    expect(() => mergeWebSettings(DEFAULT_SETTINGS, { dateTimeZone: '+08:00' })).toThrow(
      'Invalid settings patch.'
    )
    expect(() => mergeWebSettings(DEFAULT_SETTINGS, { dateTimeZone: 'UTC+08:00' })).toThrow(
      'Invalid settings patch.'
    )
    expect(() => mergeWebSettings(DEFAULT_SETTINGS, { dateTimeZone: 'Etc/GMT+8' })).toThrow(
      'Invalid settings patch.'
    )
  })
})

it('persists separate catalog and result sorting preferences', () => {
  expect(
    mergeWebSettings(DEFAULT_SETTINGS, {
      collectionSort: 'alphaDesc',
      resultFieldSort: 'natural',
      resultIdFirst: false
    })
  ).toMatchObject({ collectionSort: 'alphaDesc', resultFieldSort: 'natural', resultIdFirst: false })
  expect(() =>
    mergeWebSettings(DEFAULT_SETTINGS, { resultFieldSort: 'invalid' as never })
  ).toThrow()
  expect(() => mergeWebSettings(DEFAULT_SETTINGS, { resultIdFirst: 'true' as never })).toThrow()
})
