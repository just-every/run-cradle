import branding from '../../branding.json' with { type: 'json' }
import { UploadSource } from './upload-source'
import { SourcePicker } from '../evidence/source-picker'
import { AdoptionPanel } from './adoption-panel'
import { useEffect, useState } from 'react'
import { candidateEntityId, constructionNeedsText, type Candidate, type CandidateDetail, type ConstructionNeed, type ConstructionReadiness, type Evaluation } from '../../domains/construction/contracts'
import { OperatorFeaturePage } from '../../core/app/screens/operator-feature-page'
import { useCommand, useResource } from '../shared/api'
import { CommandFeedback, Consequences, Empty, ResourceState } from '../shared/presentation'

export function OperationStudioPage({ candidateId }: { candidateId?: string }) {
  const readiness = useResource<ConstructionReadiness>('/api/v1/construction/readiness')
  return <OperatorFeaturePage currentPath="/app/operations/studio" title=""><div className="cr-page"><ResourceState resource={readiness.resource} operation="App studio" retry={readiness.refresh}>{value => value.ready ? <Studio candidateId={candidateId} /> : <NotSetUp missing={value.missing} />}</ResourceState></div></OperatorFeaturePage>
}
/** Nothing here can fail: the page says what the installation is missing and offers the way to build that works today. */
function NotSetUp({ missing }: { missing: ConstructionNeed[] }) {
  return <><header className="cr-page-header"><h1>App studio</h1><a href="/app/operations" className="cr-link">Your operations</a></header><section className="cr-state" aria-live="polite"><h2>Not set up on this installation yet</h2><p>App studio needs {constructionNeedsText(missing)}.</p><div className="cr-actions"><a className="cr-button" href="/app/records">Build a base in Records</a></div></section></>
}
function Studio({ candidateId }: { candidateId?: string }) {
  const [outcome, setOutcome] = useState('')
  const [selectedSources, setSelectedSources] = useState<string[]>([])
  const command = useCommand<Candidate>('prepare-operation')
  const [preparedId, setPreparedId] = useState(candidateId)
  useEffect(() => setPreparedId(candidateId), [candidateId])
  useEffect(() => { if (command.result.state === 'committed' && command.result.value?.id) setPreparedId(command.result.value.id) }, [command.result])
  return <><header className="cr-page-header"><div><p className="cr-eyebrow">Your next operation</p><h1>What should {branding.name} handle?</h1></div><a href="/app/operations" className="cr-link">Your operations</a></header>{preparedId ? <CandidateReview key={preparedId} candidateId={preparedId} /> : <div className="cr-split"><form className="cr-form cr-stack" onSubmit={e => { e.preventDefault(); void command.submit('/api/v1/commands/candidate.prepare', { appId: null, brief: outcome, sourceIds: selectedSources, parentReleaseId: null }, []) }}><div className="cr-field"><label htmlFor="operation-outcome">The outcome you want</label><textarea id="operation-outcome" value={outcome} required onChange={e => setOutcome(e.target.value)} placeholder="Describe the work, its constraints, and what a good outcome looks like." /></div><h2>Use the work you already have</h2><UploadSource onAdded={source => setSelectedSources(value => value.includes(source.id) ? value : [...value, source.id])} /><SourcePicker selected={selectedSources} onChange={setSelectedSources} /><CommandFeedback {...command} /><div className="cr-actions"><button className="cr-button" disabled={!outcome.trim() || !['idle', 'failed'].includes(command.result.state)}>Prepare operation</button></div></form><aside className="cr-card"><h2>First, a prepared proposal</h2><p>You review the working application, who can see what and what it costs before anything is adopted.</p></aside></div>}</>
}
function CandidateReview({ candidateId }: { candidateId: string }) {
  const candidate = useResource<CandidateDetail>(`/api/v1/candidates/${candidateId}`, { refreshMs: 5000 })
  const command = useCommand<Candidate>(`candidate:${candidateId}`)
  const [instruction, setInstruction] = useState('')
  useEffect(() => { if (command.result.state === 'committed') candidate.refresh() }, [command.result.state])
  return <ResourceState resource={candidate.resource} operation="prepared operation" retry={candidate.refresh}>{detail => <><header className="cr-page-header"><div><span className="cr-eyebrow">{detail.candidate.state.replaceAll('_', ' ')}</span><h2>{detail.candidate.brief}</h2></div><button className="cr-button cr-button--quiet" onClick={candidate.refresh}>Refresh</button></header>{detail.candidate.failure && <p className="cr-notice" role="alert">{detail.candidate.failure.message}</p>}<div className="cr-split"><section><h2>What changes</h2><Consequences value={detail.candidate.impact} appId={detail.candidate.appId ?? undefined} />{Object.entries(detail.candidate.diff).map(([kind, changes]) => changes.length > 0 && <details className="cr-detail" key={kind}><summary>{kind === 'inFlight' ? 'Work already in progress' : kind.charAt(0).toUpperCase() + kind.slice(1)}</summary><ul>{changes.map((change, i) => <li key={i}>{change}</li>)}</ul></details>)}{detail.candidate.previewUrl?.startsWith('/') && !detail.candidate.previewUrl.startsWith('//') && detail.build?.state === 'succeeded' && <p><a className="cr-button cr-button--quiet" href={detail.candidate.previewUrl} target="_blank" rel="noopener noreferrer">Open isolated working preview ↗</a></p>}<form className="cr-detail" onSubmit={event => { event.preventDefault(); void command.submit('/api/v1/commands/candidate.revise', { candidateId, instruction, sourceSnapshotId: detail.source.id }, [{ ref: { appId: detail.candidate.appId!, entityId: candidateEntityId, recordId: candidateId }, version: detail.candidate.version }]) }}><div className="cr-field"><label htmlFor="candidate-correction">Change a business rule</label><textarea id="candidate-correction" required value={instruction} onChange={e => setInstruction(e.target.value)} /></div><button className="cr-button cr-button--quiet" disabled={!detail.candidate.appId || !instruction.trim() || !['idle', 'failed', 'committed'].includes(command.result.state)}>Prepare this correction</button></form></section><aside><h2>Readiness</h2>{detail.candidate.evaluationIds.map(id => <EvaluationSummary key={id} id={id} />)}{detail.candidate.evaluationIds.length === 0 && <Empty title="Evaluation not recorded">Adoption stays unavailable until the required independent checks pass.</Empty>}<AdoptionPanel candidate={detail.candidate} onChanged={candidate.refresh} /></aside></div><CommandFeedback {...command} /><details className="cr-detail"><summary>Owned source and build evidence</summary><p>Snapshot {detail.source.id} · {detail.source.sha256}</p><p>Build: {detail.build?.state ?? 'Not completed'}</p>{detail.source.files.map(file => <details key={file.path}><summary>{file.path}</summary><pre style={{ overflow: 'auto' }} tabIndex={0}>{file.content}</pre></details>)}</details></>}</ResourceState>
}
function EvaluationSummary({ id }: { id: string }) {
  const evaluation = useResource<Evaluation>(`/api/v1/evaluations/${id}`)
  return <ResourceState resource={evaluation.resource} operation="evaluation" retry={evaluation.refresh}>{value => <article className="cr-card"><h3>{value.mode.replaceAll('_', ' ')} · {value.state}</h3><p>{value.passed} passed / {value.eligible} eligible cases; {value.evaluated} evaluated.</p>{value.skipped.map((skip, i) => <p key={i}>{skip.count} skipped: {skip.reason}</p>)}<p>Independent evaluator: {value.evaluatorId}</p></article>}</ResourceState>
}
