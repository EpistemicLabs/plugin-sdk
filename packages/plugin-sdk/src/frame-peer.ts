import type { Readable, Writable } from 'stream'
import { decodeFrame, encodeFrame, MAX_FRAME_BYTES, PROTOCOL_VERSION, readResult, refusalOf } from './channel-protocol'
import type { ErrorCode, MethodName, MethodResult, ParamsOf, RefusedFrame, RequestFrame, ResponseFrame, Side } from './channel-protocol'

/** A failure as the other side may know it: a code, no text. */
export class ChannelError extends Error {
  constructor(readonly code: ErrorCode, readonly retryable: boolean) {
    super(code)
  }
}

/** The result of a request, or its failure thrown. */
export function resultOf<R>(answer: { ok: true; result: R } | { ok: false; code: ErrorCode; retryable: boolean }): R {
  if (!answer.ok) throw new ChannelError(answer.code, answer.retryable)
  return answer.result
}

/** ended: the pipe did; bad_line: too large or no frame; stuck: the other side stopped reading; hung: too much of what it gave up on never ended; closed: by this side. */
export type CloseReason = 'ended' | 'bad_line' | 'stuck' | 'hung' | 'closed'

/** What came of a request. Not `issued`: it never left this side, so nothing came of it over there. */
export interface Exchange {
  issued: boolean
  /** null: none in time, or the connection ended. */
  response: ResponseFrame | null
}

interface Waiting {
  line: string
  bytes: number
  done(exchange: Exchange): void
}

export interface RequestOptions {
  timeoutMs?: number
  /** Nobody waits for the answer any more: the other side is told to stop. */
  signal?: AbortSignal
}

export interface FramePeerOptions {
  /** Which side this one is. */
  side: Side
  input: Readable
  output: Writable
  /** Answers a request of the other side; `signal` ends when it is cancelled or the connection is over. */
  handle(request: RequestFrame, signal: AbortSignal): Promise<unknown>
  /** Called once. */
  onClosed(reason: CloseReason): void
  /** A frame that could not be read; a request among them was answered with its refusal. */
  onRefused?(refused: RefusedFrame): void
  /** How many requests of the other side are worked on at once. */
  maxOpen?: number
}

const DEFAULT_TIMEOUT_MS = 60_000
const DEFAULT_MAX_OPEN = 64
/** How many of this side's requests are out at once; the rest wait here. Fewer than a side takes, so none is refused. */
const MAX_ASKED = 32
/** How many requests wait here for their turn, beside their size. */
const MAX_WAITING = 1_024
/** Cancelled requests whose work goes on: with this many the other side's would no longer all find room, so a new process has to take over. */
const MAX_HUNG = DEFAULT_MAX_OPEN - MAX_ASKED
/** What is in memory at most, each: requests that wait here, requests being worked on, frames the other side has not read yet. */
const MAX_HELD_BYTES = 4 * MAX_FRAME_BYTES
const NEWLINE = 0x0a

const failure = (id: string, code: ErrorCode, retryable: boolean): ResponseFrame => ({ v: PROTOCOL_VERSION, type: 'response', id, ok: false, error: { code, retryable } })

/** One side of the channel protocol on a pair of pipes: it asks, and it answers what the other side asks. */
export class FramePeer {
  /** Requests that went out, by their ids. */
  private readonly asked = new Map<string, (exchange: Exchange) => void>()
  /** Requests not written yet, by their ids. */
  private readonly waiting = new Map<string, Waiting>()
  private waitingBytes = 0
  private readonly working = new Map<string, AbortController>()
  private workingOn = { requests: 0, bytes: 0, cancelled: 0 }
  private line: Buffer[] = []
  private lineBytes = 0
  private nextId = 1
  private closed = false

  constructor(private readonly options: FramePeerOptions) {
    const { input, output } = options
    input.on('data', (chunk: Buffer) => this.take(chunk))
    for (const event of ['end', 'close', 'error']) input.on(event, () => this.end('ended'))
    for (const event of ['close', 'error']) output.on(event, () => this.end('ended'))
    output.on('drain', () => this.release())
  }

  /** The answer to a request; null for none in time, or when the connection ended. */
  async request<M extends MethodName>(method: M, params: ParamsOf<M>, options?: RequestOptions): Promise<ResponseFrame | null> {
    return (await this.exchange(method, params, options)).response
  }

  /** Asks, and says whether the request went out at all: one that finds no room to wait, or no time to go, did not. */
  exchange<M extends MethodName>(method: M, params: ParamsOf<M>, { timeoutMs = DEFAULT_TIMEOUT_MS, signal }: RequestOptions = {}): Promise<Exchange> {
    const unissued = (response: ResponseFrame | null): Promise<Exchange> => Promise.resolve({ issued: false, response })
    if (this.closed || signal?.aborted) return unissued(null)
    const id = String(this.nextId++)
    let line: string
    try {
      line = encodeFrame({ v: PROTOCOL_VERSION, type: 'request', id, method, params } as RequestFrame)
    } catch {
      // Too large for a frame, now and on every other try.
      return unissued(failure(id, 'invalid_request', false))
    }
    const bytes = Buffer.byteLength(line)
    if (this.waiting.size >= MAX_WAITING || (this.waiting.size > 0 && this.waitingBytes + bytes > MAX_HELD_BYTES)) return unissued(failure(id, 'busy', true))
    return new Promise((resolve) => {
      const giveUp = (): void => {
        const waiting = this.unqueue(id)
        if (waiting) return waiting.done({ issued: false, response: null })
        this.settle(id, null)
        this.write(encodeFrame({ v: PROTOCOL_VERSION, type: 'cancel', id }))
      }
      const timer = setTimeout(giveUp, timeoutMs)
      signal?.addEventListener('abort', giveUp, { once: true })
      const done = (exchange: Exchange): void => {
        clearTimeout(timer)
        signal?.removeEventListener('abort', giveUp)
        resolve(exchange)
      }
      this.waiting.set(id, { line, bytes, done })
      this.waitingBytes += bytes
      this.release()
    })
  }

  /** The result of a request, read by its method. A send has three outcomes: ask it with `request` and readSendOutcome. */
  async ask<M extends Exclude<MethodName, 'message.send' | 'message.sendFile'>>(method: M, params: ParamsOf<M>, options?: RequestOptions): Promise<MethodResult<M>> {
    const response = await this.request(method, params, options)
    return response ? readResult(method, response) : { ok: false, code: 'unreachable', retryable: true }
  }

  /** Ends the connection; what was written before still goes out. */
  close(): void {
    this.end('closed')
  }

  private take(chunk: Buffer): void {
    let rest = chunk
    while (!this.closed) {
      const at = rest.indexOf(NEWLINE)
      const part = at === -1 ? rest : rest.subarray(0, at)
      this.lineBytes += part.length
      // The newline counts too, as it does where a frame is written.
      if (this.lineBytes >= MAX_FRAME_BYTES) return this.end('bad_line')
      this.line.push(part)
      if (at === -1) return
      const line = Buffer.concat(this.line).toString('utf8')
      const bytes = this.lineBytes
      this.line = []
      this.lineBytes = 0
      this.receive(line, bytes)
      rest = rest.subarray(at + 1)
    }
  }

  private receive(line: string, bytes: number): void {
    const decoded = decodeFrame(line, this.options.side === 'host' ? 'plugin' : 'host')
    if (!decoded.ok) {
      if (decoded.reason === 'too_large' || decoded.reason === 'not_json') return this.end('bad_line')
      const refusal = refusalOf(decoded)
      if (refusal) this.write(encodeFrame(refusal))
      if (decoded.type === 'response' && decoded.id !== undefined) this.settle(decoded.id, failure(decoded.id, 'bad_answer', false))
      this.options.onRefused?.(decoded)
      return
    }
    const { frame } = decoded
    if (frame.type === 'response') this.settle(frame.id, frame)
    else if (frame.type === 'cancel') this.cancel(frame.id)
    else void this.answer(frame, bytes)
  }

  private settle(id: string, response: ResponseFrame | null): void {
    const done = this.asked.get(id)
    if (!done) return
    this.asked.delete(id)
    done({ issued: true, response })
    this.release()
  }

  private unqueue(id: string): Waiting | undefined {
    const waiting = this.waiting.get(id)
    if (waiting && this.waiting.delete(id)) this.waitingBytes -= waiting.bytes
    return waiting
  }

  /** Writes waiting requests, oldest first, while the other side takes more and has read what was written before. */
  private release(): void {
    for (const [id, { line, done }] of this.waiting) {
      if (this.closed || this.asked.size >= MAX_ASKED || this.options.output.writableNeedDrain) return
      this.unqueue(id)
      this.asked.set(id, done)
      this.write(line)
    }
  }

  private cancel(id: string): void {
    const work = this.working.get(id)
    if (!work) return
    this.working.delete(id)
    this.write(encodeFrame(failure(id, 'cancelled', true)))
    this.workingOn.cancelled += 1
    work.abort()
    if (this.workingOn.cancelled >= MAX_HUNG) this.end('hung')
  }

  private async answer(request: RequestFrame, bytes: number): Promise<void> {
    const { id } = request
    // Two open requests of one id could not be answered apart.
    if (this.working.has(id)) return this.end('bad_line')
    const { workingOn } = this
    if (workingOn.requests >= (this.options.maxOpen ?? DEFAULT_MAX_OPEN) || (workingOn.requests > 0 && workingOn.bytes + bytes > MAX_HELD_BYTES)) {
      return this.write(encodeFrame(failure(id, 'busy', true)))
    }
    const work = new AbortController()
    this.working.set(id, work)
    workingOn.requests += 1
    workingOn.bytes += bytes
    const line = await this.work(request, work.signal)
    workingOn.requests -= 1
    workingOn.bytes -= bytes
    // A cancelled request has its answer already.
    if (this.working.get(id) !== work) {
      workingOn.cancelled -= 1
      return
    }
    this.working.delete(id)
    this.write(line)
  }

  private async work(request: RequestFrame, signal: AbortSignal): Promise<string> {
    const { id } = request
    let result: unknown
    try {
      result = await this.options.handle(request, signal)
    } catch (error) {
      return encodeFrame(error instanceof ChannelError ? failure(id, error.code, error.retryable) : failure(id, 'internal', true))
    }
    try {
      return encodeFrame({ v: PROTOCOL_VERSION, type: 'response', id, ok: true, result })
    } catch {
      // A result no frame can carry is none on the next try either.
      return encodeFrame(failure(id, 'internal', false))
    }
  }

  private write(line: string): void {
    if (this.closed) return
    this.options.output.write(line)
    if (this.options.output.writableLength > MAX_HELD_BYTES) this.end('stuck')
  }

  private end(reason: CloseReason): void {
    if (this.closed) return
    this.closed = true
    const waiting = [...this.waiting.keys()].map((id) => this.unqueue(id))
    this.line = []
    if (reason === 'stuck') this.options.output.destroy()
    else if (!this.options.output.writableEnded) this.options.output.end()
    for (const unissued of waiting) unissued?.done({ issued: false, response: null })
    for (const id of [...this.asked.keys()]) this.settle(id, null)
    for (const work of this.working.values()) work.abort()
    this.working.clear()
    this.options.onClosed(reason)
  }
}
