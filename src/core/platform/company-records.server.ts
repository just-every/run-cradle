import type { RequestContext, Principal } from '../../domains/authority/ports'
import type { SchemaDraft } from '../../domains/records/manual/contracts'
import type { CellValue } from '../../contracts/primitives'
import { canonicalHash } from '../../domains/admission/canonical'
import { createAuthorizedRecordCreatePreparer, registerRecordActions } from '../../domains/records/actions.server'
import { RECORD_SCHEMA_ENTITY_ID } from '../../domains/records/contracts'
import { createRecordServices } from '../../domains/records/service.server'
import { startingTemplateIds } from '../../domains/records/starting-bases'
import { newField, templateFields } from '../../ui/records/schema/template-fields'
import { createLaunchFoundation } from '../app/composition/launch.server'
import { createUlid } from '../shared/ids'
import { companyPrice, readCompanyProfile, type CompanyProfile } from './company-first-run.server'
import { createPlatform } from './index'
import { adoptStartingBase, type StartingBaseStorage } from './starting-bases.server'
import type { PlatformBindings } from './bindings'

function draftFor(profile: CompanyProfile): SchemaDraft {
  const appId = createUlid()
  const { table, select, link } = templateFields(appId)
  const text = (label: string, required = false) => ({ ...newField(label), required })
  const catalogue = profile.offers?.length
    ? table('Offerings', [text('Offering', true), text('Description'), newField('Price', 'money'), newField('Minutes', 'number')])
    : table('Company', [text('Company name', true), text('Description'), text('Email'), text('Phone'), text('Address'), newField('Website', 'url')])
  const status = select('Status', ['New', 'In progress', 'Closed'])
  const requests = table('Requests', [
    text('Request', true), text('Customer'), text('Contact'), text('Details'),
    { ...status, defaultValue: status.options[0]!.id },
    ...(profile.offers?.length ? [link('Offering', catalogue)] : []),
  ])
  return { appId, name: 'Customer requests', tables: [catalogue, requests] }
}

/** The first-owner coordinator serializes adoption and retains the draft across a crash. */
export async function claimCompanyBase(env: PlatformBindings, storage: StartingBaseStorage, principal: Principal, restored: boolean) {
  if (restored || startingTemplateIds(env.WORKSPACE_TEMPLATES).length) return
  const profile = await readCompanyProfile(env.DB)
  if (!profile) return
  let draft = await storage.get<SchemaDraft>('company-base-draft')
  const ctx: RequestContext = { principal, requestId: createUlid(), now: new Date().toISOString(), ingress: 'http' }
  if (!draft) {
    if (await env.DB.prepare('SELECT 1 FROM manual_record_bases LIMIT 1').first()) return
    draft = draftFor(profile)
    await storage.put('company-base-draft', draft)
  }
  const workspace = await env.DB.prepare("SELECT name,currency FROM workspace WHERE id='workspace'").first<{ name: string; currency: string }>()
  if (!workspace) throw new Error('The company records base requires an initialized workspace.')
  const currency = profile.currency ?? workspace.currency
  const rows: (CellValue | undefined)[][] = profile.offers?.length
    ? profile.offers.map(offer => [offer.name, offer.description, offer.price === undefined ? undefined : companyPrice(offer.price, currency), offer.minutes?.toString()])
    : [[workspace.name, profile.about, profile.email, profile.phone, profile.address, profile.website]]

  const { appId } = draft
  if (!await env.DB.prepare('SELECT 1 FROM manual_record_bases WHERE id=?').bind(appId).first()) {
    await adoptStartingBase(env, ctx, draft)
  }
  const [catalogue, requests] = draft.tables as [SchemaDraft['tables'][number], SchemaDraft['tables'][number]]
  const platform = createPlatform(env)
  const foundation = await createLaunchFoundation(platform)
  const { policy, descriptors, inertAdmission } = foundation
  const services = createRecordServices(env.DB, descriptors, policy, platform.auth.configuration.sessionSecret)
  const action = 'record.create'
  const canonicalInputHash = await canonicalHash({ source: 'installation.company', rows: rows.map(row => row.map(value => value ?? null)) })
  if (!await inertAdmission.replay(ctx, appId, action, appId, canonicalInputHash)) {
    const prepare = createAuthorizedRecordCreatePreparer(services)
    const expected = [{ ref: { appId, entityId: RECORD_SCHEMA_ENTITY_ID, recordId: catalogue.id }, version: 1 }]
    const plans = await Promise.all(rows.map(row => prepare(ctx, {
      commandId: appId, expected,
      input: { appId, entityId: catalogue.id, values: Object.fromEntries(catalogue.fields.map((field, index) => [field.id, row[index] ?? null])) },
    })))
    const [first, ...rest] = plans
    await inertAdmission.commit(ctx, {
      ...first!, canonicalInputHash,
      guards: [...plans.flatMap(plan => plan.guards), ...rest.flatMap(plan => plan.permit.guards)],
      mutations: [...plans.flatMap(plan => plan.mutations), ...rest.flatMap(plan => plan.permit.reservationMutations)],
      audit: plans.flatMap(plan => plan.audit),
      changed: plans.flatMap(plan => plan.changed ?? []),
      committedResult: { imported: rows.length },
    })
  }

  registerRecordActions(foundation.commands, services)
  await foundation.commands.get('form.save')!.execute(ctx, {
    commandId: requests.id, expected: [],
    input: { form: {
      appId, entityId: requests.id, title: 'New customer request',
      fields: requests.fields.map(field => ({ fieldId: field.id, label: field.label, required: field.required, help: '' })),
      submitAction: 'record.create', authenticated: true,
    } },
  })
}
