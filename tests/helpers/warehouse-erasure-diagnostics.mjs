import { subscribe, unsubscribe } from 'node:diagnostics_channel'
import { performance } from 'node:perf_hooks'

const erasePath = '/api/v1/commands/member.erase'
const errorNames = new Set([
 'Error', 'TypeError', 'AbortError', 'TimeoutError', 'AggregateError', 'SocketError', 'ConnectTimeoutError',
 'HeadersTimeoutError', 'BodyTimeoutError', 'RequestAbortedError', 'ClientClosedError', 'ClientDestroyedError',
 'ResponseStatusCodeError', 'ResponseContentLengthMismatchError', 'RequestContentLengthMismatchError',
])
const errorCodes = new Set([
 'ECONNREFUSED', 'ECONNRESET', 'ECONNABORTED', 'ETIMEDOUT', 'EPIPE', 'EHOSTUNREACH', 'ENETUNREACH',
 'EADDRNOTAVAIL', 'ENOTFOUND', 'EAI_AGAIN', 'ABORT_ERR', 'ERR_STREAM_PREMATURE_CLOSE', 'ERR_STREAM_DESTROYED',
 'UND_ERR_SOCKET', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT', 'UND_ERR_ABORTED',
 'UND_ERR_CLOSED', 'UND_ERR_DESTROYED', 'UND_ERR_RESPONSE_STATUS_CODE', 'UND_ERR_RES_CONTENT_LENGTH_MISMATCH',
 'UND_ERR_REQ_CONTENT_LENGTH_MISMATCH',
])
const loopbackAddresses = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1'])

function errorDetails(error, depth = 0) {
 if (!error || depth === 5) return undefined
 const { name, code, cause, errors } = error
 return {
  name: errorNames.has(name) ? name : 'UnknownError',
  code: errorCodes.has(code) ? code : undefined,
  cause: errorDetails(cause, depth + 1),
  errors: Array.isArray(errors) ? errors.slice(0, 4).map(entry => errorDetails(entry, depth + 1)) : undefined,
 }
}

// Observe the existing Undici request without changing its dispatcher or retry behavior.
export async function traceErasureBatch({ origin, refusalDestination, batch, maxBatches, stageStarted }, send) {
 const started = performance.now()
 const elapsed = since => Math.round(performance.now() - since)
 let request, socket, transportError
 const events = []
 const opened = new WeakSet()
 const record = (event, detail) => events.push({ event, elapsedMs: elapsed(started), ...detail })
 const socketEvents = {
  end: () => record('socket-end'),
  timeout: () => record('socket-timeout'),
  error: error => record('socket-error', { error: errorDetails(error) }),
  close: hadError => record('socket-close', { hadError }),
 }
 const detachSocket = () => {
  for (const [event, listener] of Object.entries(socketEvents)) socket?.off(event, listener)
 }
 const channels = {
  'undici:request:create': ({ request: created }) => {
   if (!request && created.origin === origin && created.method === 'POST' && created.path === erasePath) {
    request = created
    record('request-created')
   }
  },
  'undici:client:connected': ({ socket: connection }) => {
   if (loopbackAddresses.has(connection.remoteAddress)) opened.add(connection)
  },
  'undici:client:sendHeaders': ({ request: sent, socket: connection }) => {
   if (sent !== request || !loopbackAddresses.has(connection.remoteAddress)) return
   detachSocket()
   socket = connection
   record('loopback-headers-sent', { openedDuringBatch: opened.has(socket) })
   for (const [event, listener] of Object.entries(socketEvents)) socket.on(event, listener)
  },
  'undici:request:headers': ({ request: answered, response }) => {
   if (answered === request) record('response-headers', { status: response.statusCode })
  },
  'undici:request:error': ({ request: failed, error }) => {
   if (failed !== request) return
   transportError = errorDetails(error)
   record('request-error')
  },
 }
 for (const [channel, listener] of Object.entries(channels)) subscribe(channel, listener)
 try {
  return await send()
 } catch (error) {
  console.error('CRADLE_ERASURE_PROBE_FAILURE', JSON.stringify({
   stage: 'warehouse-refusal-probe', refusalDestination, batch, maxBatches,
   stageElapsedMs: elapsed(stageStarted), batchElapsedMs: elapsed(started),
   error: errorDetails(error), transportError, events,
   socket: socket ? {
    peer: 'loopback', destroyed: socket.destroyed, readableEnded: socket.readableEnded,
    writableEnded: socket.writableEnded, bytesRead: socket.bytesRead, bytesWritten: socket.bytesWritten,
   } : null,
  }))
  throw error
 } finally {
  for (const [channel, listener] of Object.entries(channels)) unsubscribe(channel, listener)
  detachSocket()
 }
}
