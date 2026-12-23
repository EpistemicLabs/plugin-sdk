// Runs the made-up Field Notes service of the tests, to try the plugin in Pandos without a real one: it shows each note
// the plugin posts, and what you type here is a person's reply to the last of them.
import { createInterface } from 'node:readline'
import { build } from 'esbuild'

const { outputFiles } = await build({ entryPoints: ['tests/fake-service.ts'], bundle: true, platform: 'node', format: 'esm', write: false })
const { startFakeService } = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`)
// Ids from the clock: started again, its notes are still later than the ones Pandos has read.
const service = await startFakeService({ port: Number(process.env.PORT ?? 4390), first: Date.now() })

console.log(`The made-up Field Notes service runs. In Pandos, add a sign-in with:
  API key                 ${service.values.apiKey}
  Address of the service  ${service.values.service}
Then have an agent post a note, and type a reply here. Ctrl+C ends it.`)

let shown = 0
setInterval(() => {
  for (; shown < service.notes.length; shown++) {
    const { author, room, text } = service.notes[shown]
    console.log(`${author} in ${room}: ${text}`)
  }
}, 200)
createInterface({ input: process.stdin }).on('line', (line) => {
  const last = service.notes.findLast(({ own }) => own)
  if (!last) console.log('No note to reply to yet: have an agent post one first.')
  else if (line.trim() !== '') service.write(last.room, line, last.thread)
})
