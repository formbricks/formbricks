// PROTOTYPE (ENG-8699). The reproduction from honojs/node-server#442, unchanged, run on the installed version.
import { serve } from '@hono/node-server'
import { get } from 'node:http'

const chunk = new Uint8Array(64 * 1024).fill(0x2e)
let sent = 0
const body = () =>
  new ReadableStream({
    pull(ctrl) {
      // 4 MB, more than the socket buffers hold, then fail.
      if ((sent += chunk.length) > 4 * 1024 * 1024) ctrl.error(new Error('database lost'))
      else ctrl.enqueue(chunk)
    },
  })

const server = serve({ fetch: () => new Response(body()), port: 0 }, ({ port }) => {
  get({ port }, (res) => {
    res.pause() // a slow client: the server fills the socket and waits on `drain`
    setTimeout(() => {
      let tail = ''
      res.setEncoding('latin1')
      res.on('data', (c) => (tail = (tail + c).slice(-40)))
      res.on('end', () => report(res.complete, tail))
      res.on('aborted', () => report(false, tail))
      res.on('error', () => report(false, tail))
      res.resume()
    }, 1000)
  })
})

function report(complete, tail) {
  console.log({ complete, tail: tail.replace(/\.+/g, '…') })
  console.log(complete ? 'BUG: a failed body looks complete' : 'OK: the body is cut')
  server.close()
  process.exit(complete ? 1 : 0)
}
