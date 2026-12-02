import { createFileRoute, redirect } from '@tanstack/react-router'

export const Route = createFileRoute('/app/import')({
  beforeLoad: () => {
    throw redirect({ to: '/app/records', search: { import: 'base', job: undefined, receipt: undefined } })
  },
})
