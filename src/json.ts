// Compiles a message schema into JSON encode/decode functions following the
// proto3 canonical JSON mapping (https://protobuf.dev/programming-guides/json/),
// except that field names are the TypeScript keys as written.
//
// Encoding builds a plain JSON-ready object with a generated function per
// message and hands it to JSON.stringify (measured ~2.5x faster than string
// concatenation in V8). Decoding converts the output of JSON.parse the same way.

import type { MessageDef, MessageSchema, ScalarDef, ScalarType, Thunk } from './schema.ts'
import { DEFAULT, isSet, readProp } from './compile.ts'
import { ProtoError } from './wire.ts'

export interface JsonCodec<O, I> {
  encode(value: I): string
  /** Accepts JSON text or an already parsed value. */
  decode(json: string | object): O
  /** Generated JavaScript, handy for debugging. */
  readonly source: string
}

const resolve = (ref: Thunk<MessageSchema<any, any>>) => (typeof ref === 'function' ? ref() : ref)

// ---------------------------------------------------------------------------
// Runtime helpers called by the generated code.

function describe(v: unknown): string {
  if (Array.isArray(v)) return 'an array'
  if (v === null) return 'null'
  if (typeof v === 'object') return 'an object'
  return JSON.stringify(v) ?? String(v)
}

function fail(field: string, expected: string, v: unknown): never {
  throw new ProtoError(`invalid JSON for field "${field}": expected ${expected}, got ${describe(v)}`)
}

// A JSON number, also accepted inside a string ("12", "1e3").
const NUMBER = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/
const INTEGER = /^-?(?:0|[1-9]\d*)$/

function toNumber(v: unknown): number | undefined {
  if (typeof v === 'number') return v
  if (typeof v === 'string' && NUMBER.test(v)) return Number(v)
  return undefined
}

const int32 =
  (type: string, lo: number, hi: number) =>
  (v: unknown, field: string): number => {
    const n = toNumber(v)
    if (n === undefined || !Number.isInteger(n) || n < lo || n > hi) fail(field, type, v)
    return n + 0 // -0 -> 0
  }

const int64 =
  (type: string, lo: bigint, hi: bigint) =>
  (v: unknown, field: string): bigint => {
    let b: bigint | undefined
    if (typeof v === 'string' && INTEGER.test(v)) b = BigInt(v)
    else {
      const n = toNumber(v)
      if (n !== undefined && Number.isInteger(n)) b = BigInt(n)
    }
    if (b === undefined || b < lo || b > hi) fail(field, type, v)
    return b
  }

function double(v: unknown, field: string): number {
  if (typeof v === 'string') {
    if (v === 'NaN') return NaN
    if (v === 'Infinity') return Infinity
    if (v === '-Infinity') return -Infinity
  }
  const n = toNumber(v)
  // Infinity here means the literal overflowed (JSON has no Infinity token).
  if (n === undefined || !Number.isFinite(n)) fail(field, 'double', v)
  return n
}

function float(v: unknown, field: string): number {
  const n = double(v, field)
  const f = Math.fround(n)
  if (Number.isFinite(n) && !Number.isFinite(f)) fail(field, 'float', v)
  return f
}

function bool(v: unknown, field: string): boolean {
  if (v !== true && v !== false) fail(field, 'bool', v)
  return v
}

function string(v: unknown, field: string): string {
  if (typeof v !== 'string') fail(field, 'string', v)
  return v
}

function boolKey(k: string, field: string): boolean {
  if (k === 'true') return true
  if (k === 'false') return false
  fail(field, 'map key "true" or "false"', k)
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
const B64_LOOKUP = new Int8Array(128).fill(-1)
for (let i = 0; i < 64; i++) B64_LOOKUP[B64.charCodeAt(i)] = i
B64_LOOKUP[45] = 62 // '-' (URL-safe alphabet)
B64_LOOKUP[95] = 63 // '_'

/** Standard base64 with padding. Exported for tests. */
export function base64Encode(b: Uint8Array): string {
  let s = ''
  let i = 0
  for (; i + 2 < b.length; i += 3) {
    const n = (b[i] << 16) | (b[i + 1] << 8) | b[i + 2]
    s += B64[n >> 18] + B64[(n >> 12) & 63] + B64[(n >> 6) & 63] + B64[n & 63]
  }
  if (b.length - i === 1) {
    const n = b[i] << 16
    s += B64[n >> 18] + B64[(n >> 12) & 63] + '=='
  } else if (b.length - i === 2) {
    const n = (b[i] << 16) | (b[i + 1] << 8)
    s += B64[n >> 18] + B64[(n >> 12) & 63] + B64[(n >> 6) & 63] + '='
  }
  return s
}

/** Standard or URL-safe base64, padding optional. Returns undefined if invalid. Exported for tests. */
export function base64Decode(s: string): Uint8Array | undefined {
  let end = s.length
  while (end > 0 && s.charCodeAt(end - 1) === 61) end-- // '='
  if (s.length - end > 2 || end % 4 === 1) return undefined
  const out = new Uint8Array((end * 3) >> 2)
  let acc = 0
  let bits = 0
  let j = 0
  for (let i = 0; i < end; i++) {
    const c = s.charCodeAt(i)
    const d = c < 128 ? B64_LOOKUP[c] : -1
    if (d < 0) return undefined
    acc = ((acc << 6) | d) & 0xffffff
    bits += 6
    if (bits >= 8) {
      bits -= 8
      out[j++] = (acc >> bits) & 255
    }
  }
  return out
}

// Use the native implementations where available (Node 25+, recent browsers).
const native = Uint8Array as unknown as {
  fromBase64?: (s: string, opts: { alphabet: 'base64' | 'base64url' }) => Uint8Array
  prototype: { toBase64?: () => string }
}
const toBase64: (b: Uint8Array) => string =
  typeof native.prototype.toBase64 === 'function'
    ? (b) => (b as unknown as { toBase64(): string }).toBase64()
    : base64Encode
const fromBase64: (s: string) => Uint8Array | undefined =
  typeof native.fromBase64 === 'function'
    ? (s) => {
        try {
          return native.fromBase64!(s, { alphabet: /[-_]/.test(s) ? 'base64url' : 'base64' })
        } catch {
          return undefined
        }
      }
    : base64Decode

function bytes(v: unknown, field: string): Uint8Array {
  const b = typeof v === 'string' ? fromBase64(v) : undefined
  if (b === undefined) fail(field, 'base64 string', v)
  return b
}

/** NaN and the infinities become the strings "NaN", "Infinity", "-Infinity". */
function num(v: number): number | string {
  return Number.isFinite(v) ? v : String(v)
}

function enumIn(v: unknown, field: string, values: Map<string, number>): number {
  if (typeof v === 'string') {
    const n = values.get(v)
    if (n === undefined) fail(field, 'enum value', v)
    return n
  }
  return R.int32(v, field)
}

function enumOut(v: number, names: Map<number, string>): string | number {
  return names.get(v) ?? v
}

function notObject(v: unknown): never {
  throw new ProtoError(`invalid JSON: expected a message object, got ${describe(v)}`)
}

function multipleCases(field: string, a: string, b: string): never {
  throw new ProtoError(`invalid JSON for oneof "${field}": both "${a}" and "${b}" are set`)
}

const I32: [number, number] = [-2147483648, 2147483647]
const U32: [number, number] = [0, 4294967295]
const I64: [bigint, bigint] = [-(2n ** 63n), 2n ** 63n - 1n]
const U64: [bigint, bigint] = [0n, 2n ** 64n - 1n]

const R = {
  int32: int32('int32', ...I32),
  sint32: int32('sint32', ...I32),
  sfixed32: int32('sfixed32', ...I32),
  uint32: int32('uint32', ...U32),
  fixed32: int32('fixed32', ...U32),
  int64: int64('int64', ...I64),
  sint64: int64('sint64', ...I64),
  sfixed64: int64('sfixed64', ...I64),
  uint64: int64('uint64', ...U64),
  fixed64: int64('fixed64', ...U64),
  double,
  float,
  bool,
  string,
  bytes,
  boolKey,
  toBase64,
  num,
  enumIn,
  enumOut,
  fail,
  notObject,
  multipleCases
} satisfies Record<ScalarType, unknown> & Record<string, unknown>

// ---------------------------------------------------------------------------
// Code generation

const lit = (s: string) => JSON.stringify(s)
const IS_64 = new Set<ScalarType>(['int64', 'uint64', 'sint64', 'fixed64', 'sfixed64'])

export function compileJSON<O, I>(root: MessageSchema<O, I>): JsonCodec<O, I> {
  const ids = new Map<MessageSchema<any, any>, number>()
  const queue: MessageSchema<any, any>[] = []
  const idOf = (ref: Thunk<MessageSchema<any, any>>): number => {
    const schema = resolve(ref)
    let id = ids.get(schema)
    if (id === undefined) {
      id = queue.length
      ids.set(schema, id)
      queue.push(schema)
    }
    return id
  }

  // Values the generated code refers to (enum name tables), passed in as C.
  const consts: unknown[] = []
  const constRef = (x: unknown) => `C[${consts.push(x) - 1}]`

  /** JS expression producing the JSON-ready value for one field value. */
  function out(def: ScalarDef | MessageDef, v: string): string {
    if (def.kind === 'message') return `j${idOf(def.ref)}(${v})`
    if (def.enum) return `R.enumOut(${v}, ${constRef(new Map(Object.entries(def.enum).map(([k, n]) => [n, k])))})`
    return scalarOut(def.type, v)
  }
  function scalarOut(type: ScalarType, v: string): string {
    if (type === 'double' || type === 'float') return `R.num(${v})`
    if (IS_64.has(type)) return `("" + ${v})`
    if (type === 'bytes') return `R.toBase64(${v})`
    return v // bool, string and 32-bit integers are already JSON values
  }

  /** JS expression converting one parsed JSON value. */
  function conv(def: ScalarDef | MessageDef, v: string, field: string): string {
    if (def.kind === 'message') return `q${idOf(def.ref)}(${v})`
    if (def.enum) return `R.enumIn(${v}, ${lit(field)}, ${constRef(new Map(Object.entries(def.enum)))})`
    return `R.${def.type}(${v}, ${lit(field)})`
  }

  function genEncoder(schema: MessageSchema<any, any>, id: number): string {
    let src = `function j${id}(m) {\n  const o = {};\n  let v;\n`
    for (const [name, field] of Object.entries(schema.shape)) {
      const def = field.def
      const f = `o[${lit(name)}]`
      src += `  v = ${readProp('m', name)};\n`
      switch (def.kind) {
        case 'scalar':
        case 'message': {
          if (def.label !== 'repeated') {
            const cond = def.kind === 'scalar' && def.label === 'implicit' ? isSet(def.type, 'v') : 'v != null'
            src += `  if (${cond}) ${f} = ${out(def, 'v')};\n`
            break
          }
          const x = out(def, 'v[i]')
          src +=
            x === 'v[i]'
              ? `  if (v != null && v.length !== 0) ${f} = v;\n`
              : `  if (v != null && v.length !== 0) { const a = new Array(v.length); for (let i = 0; i < v.length; i++) a[i] = ${x}; ${f} = a; }\n`
          break
        }
        case 'map': {
          const x =
            typeof def.value === 'string'
              ? scalarOut(def.value, 'x')
              : out({ kind: 'message', no: 0, ref: def.value, label: 'implicit' }, 'x')
          // Null prototype so a "__proto__" key is stored as a plain property.
          src += `  if (v != null && v.size !== 0) { const p = Object.create(null); for (const [k, x] of v) p[k] = ${x}; ${f} = p; }\n`
          break
        }
        case 'oneof':
          src += `  if (v != null) switch (v.case) {\n`
          for (const [c, cdef] of Object.entries(def.cases)) {
            src += `    case ${lit(c)}: o[${lit(c)}] = ${out(cdef, 'v.value')}; break;\n`
          }
          src += `  }\n`
          break
      }
    }
    return src + `  return o;\n}\n`
  }

  function genDecoder(schema: MessageSchema<any, any>, id: number): string {
    const init: string[] = []
    let body = ''
    const read = (name: string) => readProp('o', name)
    for (const [name, field] of Object.entries(schema.shape)) {
      const def = field.def
      const f = `m[${lit(name)}]`
      switch (def.kind) {
        case 'scalar':
        case 'message':
          if (def.label === 'repeated') {
            init.push(`${lit(name)}: []`)
            body +=
              `  v = ${read(name)};\n` +
              `  if (v != null) { if (!Array.isArray(v)) R.fail(${lit(name)}, "an array", v); const a = ${f}; for (let i = 0; i < v.length; i++) a.push(${conv(def, 'v[i]', name)}); }\n`
          } else {
            const initial = def.kind === 'scalar' && def.label === 'implicit' ? DEFAULT[def.type] : 'undefined'
            init.push(`${lit(name)}: ${initial}`)
            body += `  v = ${read(name)};\n  if (v != null) ${f} = ${conv(def, 'v', name)};\n`
          }
          break
        case 'map': {
          init.push(`${lit(name)}: new Map()`)
          const k =
            def.key === 'string'
              ? 'k'
              : def.key === 'bool'
                ? `R.boolKey(k, ${lit(name)})`
                : `R.${def.key}(k, ${lit(name)})`
          const x =
            typeof def.value === 'string'
              ? `R.${def.value}(v[k], ${lit(name)})`
              : conv({ kind: 'message', no: 0, ref: def.value, label: 'implicit' }, 'v[k]', name)
          body +=
            `  v = ${read(name)};\n` +
            `  if (v != null) { if (typeof v !== "object" || Array.isArray(v)) R.fail(${lit(name)}, "an object", v); const p = ${f}; for (const k in v) p.set(${k}, ${x}); }\n`
          break
        }
        case 'oneof':
          init.push(`${lit(name)}: undefined`)
          for (const [c, cdef] of Object.entries(def.cases)) {
            body +=
              `  v = ${read(c)};\n` +
              `  if (v != null) { if (${f} !== undefined) R.multipleCases(${lit(name)}, ${f}.case, ${lit(c)}); ${f} = { case: ${lit(c)}, value: ${conv(cdef, 'v', c)} }; }\n`
          }
          break
      }
    }
    return (
      `function q${id}(o) {\n` +
      `  if (o === null || typeof o !== "object" || Array.isArray(o)) R.notObject(o);\n` +
      `  const m = { ${init.join(', ')} };\n  let v;\n${body}  return m;\n}\n`
    )
  }

  idOf(root)
  let source = ''
  for (let i = 0; i < queue.length; i++) source += genEncoder(queue[i], i) + genDecoder(queue[i], i)
  source += 'return [j0, q0];'

  const [enc, dec] = new Function('R', 'C', source)(R, consts) as [(v: unknown) => object, (o: unknown) => O]

  return {
    source,
    encode: (value: I) => JSON.stringify(enc(value)),
    decode(json: string | object): O {
      if (typeof json !== 'string') return dec(json)
      let parsed: unknown
      try {
        parsed = JSON.parse(json)
      } catch (e) {
        throw new ProtoError(`invalid JSON: ${(e as Error).message}`)
      }
      return dec(parsed)
    }
  }
}
