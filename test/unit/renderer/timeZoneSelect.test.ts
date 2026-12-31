import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import { TimeZoneSelect } from '@renderer/components/ui/TimeZoneSelect'
import * as timeZoneOptions from '@renderer/lib/timeZoneOptions'

it('renders the current time zone without building the searchable list', () => {
  const choices = vi.spyOn(timeZoneOptions, 'getDailyTimeZoneChoices')
  try {
    const markup = renderToStaticMarkup(
      createElement(TimeZoneSelect, { value: 'Asia/Shanghai', onChange: vi.fn() })
    )
    expect(markup).toContain('Asia/Shanghai (UTC+08:00)')
    expect(choices).not.toHaveBeenCalled()
  } finally {
    choices.mockRestore()
  }
})
