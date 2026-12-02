import branding from '../../branding.json' with { type: 'json' }
import type { OperatorAuth } from '../../../vendor/base/modules/operator-auth/index.mjs'
import type { AuthConfiguration, Principal } from './ports'
import { createUlid } from '../../core/shared/ids'
import { digest, signToken } from './crypto.server'
import { AuthorityError } from './errors'

type BaseSession = { principal: Principal; csrfHash: string }
// One read-only (GET/HEAD) request resolves its session once per database; a check that
// must re-read passes fresh, and a request that may change authority always reads afresh.
const resolved = new WeakMap<Request, Map<D1Database, Promise<BaseSession | undefined>>>()

/** A request derived from another with the same credentials (a document's API read) shares its resolution. */
export function shareResolvedSession(from: Request, to: Request) {
  let sessions = resolved.get(from)
  if (!sessions) resolved.set(from, sessions = new Map())
  resolved.set(to, sessions)
}

/** A product projection; it cannot issue or accept any credential. */
export function createBaseSessionReader(db: D1Database, config: AuthConfiguration, base: OperatorAuth) {
  const read = async (request: Request): Promise<BaseSession | undefined> => {
    const session = await base.getSession(request)
    if (!session) return undefined
    const operator = await db.prepare(`SELECT p.id,p.authentication_epoch,p.initial_owner FROM cradle_base_operators m
      JOIN authority_principals p ON p.id=m.principal_id JOIN operators o ON o.id=p.human_id
      WHERE m.base_id=? AND p.state='active' AND o.active=1`).bind(session.operatorId)
      .first<{id:string;authentication_epoch:number;initial_owner:number}>()
    if (!operator) return undefined
    if (operator.initial_owner) {
      if (!config.initializeBaseOwner) throw new AuthorityError('unconfigured','INSTALLATION coordinator is required.',503)
      await config.initializeBaseOwner(session.operatorId)
    }
    // The mirrored session is a policy handle. Its token cannot sign anyone in.
    const now=Date.now()
    const mirrored=()=>db.prepare(`SELECT s.id,s.csrf_hash FROM cradle_base_sessions m JOIN authority_sessions s ON s.id=m.session_id
      WHERE m.base_id=? AND s.principal_id=? AND s.revoked_at IS NULL AND s.authentication_epoch=?`).bind(session.id,operator.id,operator.authentication_epoch)
      .first<{id:string;csrf_hash:string}>()
    let row=await mirrored()
    if (!row) {
      const id=createUlid()
      await db.batch([
        db.prepare(`INSERT OR IGNORE INTO authority_sessions(id,principal_id,token_hash,csrf_hash,authentication_epoch,created_at,last_seen_at,expires_at)
          SELECT ?,?,?,'',?,?,?,? WHERE NOT EXISTS(SELECT 1 FROM cradle_base_sessions WHERE base_id=?)`)
          .bind(id,operator.id,`base:${session.id}`,operator.authentication_epoch,session.createdAt,now,session.expiresAt,session.id),
        db.prepare(`INSERT OR IGNORE INTO cradle_base_sessions(base_id,session_id) SELECT ?,? WHERE EXISTS(SELECT 1 FROM authority_sessions WHERE id=?)`).bind(session.id,id,id),
      ])
      row=await mirrored()
    }
    if (!row) return undefined
    await db.prepare('UPDATE authority_sessions SET last_seen_at=? WHERE id=?').bind(now,row.id).run()
    const principal: Principal={id:operator.id,kind:'human',humanId:operator.id,sessionId:row.id,baseSessionId:session.id,credentialId:null,
      issuedAt:new Date(session.createdAt).toISOString(),expiresAt:new Date(session.expiresAt).toISOString(),authenticationEpoch:operator.authentication_epoch}
    if (operator.initial_owner) await config.claimStartingBases?.(session.operatorId, principal)
    return {principal,csrfHash:row.csrf_hash}
  }
  return (request: Request, fresh = false) => {
    if (fresh || !['GET', 'HEAD'].includes(request.method)) return read(request)
    let sessions = resolved.get(request)
    if (!sessions) resolved.set(request, sessions = new Map())
    let pending = sessions.get(db)
    if (!pending) { pending = read(request); sessions.set(db, pending); pending.catch(() => sessions.delete(db)) }
    return pending
  }
}

export function createBaseProductAuth(db: D1Database, config: AuthConfiguration, base: OperatorAuth) {
  const current=createBaseSessionReader(db,config,base)
  const csrf=async(request:Request)=>{
    const s=await current(request);if(!s)throw new AuthorityError('signed_out','Sign in to continue.',401)
    const value=await signToken({purpose:'session-csrf',sessionId:s.principal.sessionId},config.sessionSecret)
    await db.prepare('UPDATE authority_sessions SET csrf_hash=? WHERE id=?').bind(await digest(value),s.principal.sessionId).run()
    return value
  }
  const requireCsrf=async(request:Request)=>{
    if(new URL(request.url).origin!==config.appOrigin||request.headers.get('origin')!==config.appOrigin||request.headers.get('sec-fetch-site')==='cross-site')throw new AuthorityError('forbidden','A same-origin request is required.')
    const s=await current(request);if(!s)throw new AuthorityError('signed_out','Sign in to continue.',401)
    if(!request.headers.get('x-csrf-token')||await digest(request.headers.get('x-csrf-token')!)!==s.csrfHash)throw new AuthorityError('forbidden','A current CSRF token is required.')
    return s
  }
  const rate=async(key:string,limit:number,window:number)=>{
    const start=Math.floor(Date.now()/window)*window
    const row=await db.prepare(`INSERT INTO authority_rate_limits(key_hash,window_start,count) VALUES(?,?,1) ON CONFLICT(key_hash) DO UPDATE SET window_start=excluded.window_start,count=CASE WHEN window_start=excluded.window_start THEN count+1 ELSE 1 END RETURNING count`).bind(await digest(key),start).first<{count:number}>()
    if(!row||row.count>limit)throw new AuthorityError('rate_limited','Too many requests.',429)
  }
  return {current,csrf,requireCsrf,rate,
    capabilities:{localDevelopmentSignIn:false,magicLink:{status:config.baseMailConfigured?'configured':'unconfigured'}},
    requestLink:async(request:Request,input:{email:string;returnTo:string})=>{
      if(!await db.prepare('SELECT singleton FROM oa_bootstrap WHERE singleton=1').first())throw new AuthorityError('unconfigured',`This installation has no owner yet. The person hosting ${branding.name} must run rer deploy again and wait for the owner claim to succeed, then return here to sign in.`,503)
      if(!config.baseMailConfigured)throw new AuthorityError('unconfigured',`Sign-in email is not configured. The person hosting ${branding.name} must configure the mail provider, sender and API key, then deploy again. For local use, run rer dev to open your workspace.`,503)
      try{return await base.requestMagicLink(request,input)}catch(error){
        if(error&&typeof error==='object'&&'code' in error&&error.code==='mail_unavailable')throw new AuthorityError('mail_unavailable',`${branding.name} could not send the sign-in email. The person hosting it must check the mail provider, sender and API key, then try again. You can recover owner access with rer signin.`,503)
        throw error
      }
    },
    signOut:async(request:Request)=>{await requireCsrf(request);return await base.signOut(request)},
    sessions:async(request:Request)=>{await current(request);const s=await base.getSession(request);if(!s)throw new AuthorityError('signed_out','Sign in to continue.',401);return(await base.listSessions(request,s.operatorId)).map(row=>({...row,current:row.id===s.id}))},
    revokeSession:async(request:Request,id:string)=>{await requireCsrf(request);await base.revokeSession(request,id)},
  }
}
