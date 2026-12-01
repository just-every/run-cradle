/** Synthetic TLS hosts resolve to their owned loopback listeners in Chromium. */
export function loopbackBrowserOptions(hostname){
 const env=Object.fromEntries(Object.entries(process.env).filter(([name])=>!/^(?:https?|all)_proxy$/i.test(name)))
 return {env,args:[`--host-resolver-rules=MAP ${hostname} 127.0.0.1`,'--no-proxy-server']}
}
