const providerKey='test-only-sendgrid-mail-edge'
const captures=new Map()

function listenerPort(value){
 if(!/^\d+$/.test(String(value))||Number(value)<1||Number(value)>65535)throw new Error('Mail fixture requires its explicit listener port')
 return Number(value)
}

/** Test-only provider edge: the real Worker serializes and sends every message. */
export async function createFixtureMail(value,otherNetworkEdge,mailResponse){
 const port=listenerPort(value),messages=[]
 if(captures.has(port))throw new Error('A live test mail capture already owns this fixture port')
 captures.set(port,messages)
 return {
  bindings:{MAIL_PROVIDER:'sendgrid',MAIL_PROVIDER_API_KEY:providerKey},
  async fetch(request){
   if(request.url!=='https://api.sendgrid.com/v3/mail/send'){
    if(otherNetworkEdge)return otherNetworkEdge(request)
    throw new Error('Unexpected external request blocked by test mail edge')
   }
   if(request.method!=='POST'||request.headers.get('authorization')!==`Bearer ${providerKey}`)throw new Error('Test mail edge received an invalid provider request')
   const message=await request.json()
   messages.push(message)
   if(mailResponse){const response=await mailResponse(message);if(response)return response}
   return new Response(null,{status:202,headers:{'x-message-id':crypto.randomUUID()}})
  },
  async close(){if(captures.get(port)===messages)captures.delete(port)}
 }
}

/** Captures stay in the fixture process, including if a test ends abruptly. */
export async function fixtureMessages(origin){
 const messages=captures.get(listenerPort(new URL(origin).port))
 if(!messages)throw new Error('Test mail capture is unavailable for this fixture port')
 return structuredClone(messages)
}
