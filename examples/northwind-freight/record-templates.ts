import { newField, templateFields, type RecordBaseTemplate } from '../../src/ui/records/schema/template-fields.ts'

export const installationTemplates: readonly RecordBaseTemplate[] = [
  {
    id: 'northwind-dispatch',
    name: 'Dispatch loads',
    description: 'Regional freight loads, service lanes, pickup dates and dispatch assignments.',
    tables(appId) {
      const { table, select } = templateFields(appId)
      const lane = select('Service lane', [
        'Columbus shuttle',
        'Cleveland lakefront',
        'Cincinnati corridor',
        'Dayton relay',
        'Spot freight',
      ])
      const status = select('Dispatch status', ['Awaiting dispatch', 'Assigned', 'Delivered'])
      return [
        table('Loads', [
          { ...newField('Load reference'), required: true, unique: true },
          { ...lane, required: true },
          newField('Pickup date', 'date'),
          newField('Tractor number'),
          { ...status, required: true, defaultValue: status.options![0]!.id },
        ]),
      ]
    },
  },
]
