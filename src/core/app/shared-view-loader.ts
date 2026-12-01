import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { sharedViewToken } from '../../domains/records/view-share/contracts'

const input = z.object({ token: z.string().regex(sharedViewToken), cursor: z.string().max(1000).optional() }).strict()

export const loadSharedView = createServerFn({ method: 'GET' })
  .inputValidator((value: z.infer<typeof input>) => input.parse(value))
  .handler(async ({ data }) => {
    const { sharedViewDocument } = await import('./shared-view-document.server')
    return sharedViewDocument(data.token, data.cursor)
  })
