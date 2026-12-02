import {createHash} from 'node:crypto'
import {once} from 'node:events'
import {connect} from 'node:tls'

/** Synthetic TLS hosts resolve to their owned loopback listeners in Chromium. */
export function loopbackBrowserOptions(hostname){
 const env=Object.fromEntries(Object.entries(process.env).filter(([name])=>!/^(?:https?|all)_proxy$/i.test(name)))
 return {env,args:[`--host-resolver-rules=MAP ${hostname} 127.0.0.1`,'--no-proxy-server']}
}

export async function loopbackTlsBrowserOptions(origin){
 const url=new URL(origin),options=loopbackBrowserOptions(url.hostname)
 const socket=connect({host:'127.0.0.1',port:Number(url.port)||443,servername:url.hostname,rejectUnauthorized:false})
 try{
  socket.setTimeout(30_000,()=>socket.destroy(new Error('Fixture TLS handshake did not finish')))
  await once(socket,'secureConnect')
  const spki=socket.getPeerX509Certificate().publicKey.export({type:'spki',format:'der'})
  const fingerprint=createHash('sha256').update(spki).digest('base64')
  // Chromium applies the pinned trust to the service worker script as well.
  return {...options,args:[...options.args,`--ignore-certificate-errors-spki-list=${fingerprint}`]}
 }finally{socket.destroy()}
}
