// Compiles a message schema into straight-line encode/decode functions with
// `new Function`, the same idea as fast-json-stringify: all field numbers, tags
// and wire types are baked in as constants, so there is no per-field lookup.

import type { FieldDef, MessageDef, MessageSchema, ScalarDef, ScalarType, Thunk } from './schema.ts'
import { ProtoError, Reader, Writer } from './wire.ts'

export interface Codec<O, I> {
  encode(value: I): Uint8Array
  decode(bytes: Uint8Array | ArrayBuffer): O
  /** Generated JavaScript, handy for debugging. */
  readonly source: string
}

const WIRE: Record<ScalarType, number> = {
  int32: 0,
  uint32: 0,
  sint32: 0,
  int64: 0,
  uint64: 0,
  sint64: 0,
  bool: 0,
  double: 1,
  fixed64: 1,
  sfixed64: 1,
  string: 2,
  bytes: 2,
  float: 5,
  fixed32: 5,
  sfixed32: 5
}

export const DEFAULT: Record<ScalarType, string> = {
  int32: '0',
  uint32: '0',
  sint32: '0',
  fixed32: '0',
  sfixed32: '0',
  double: '0',
  float: '0',
  int64: '0n',
  uint64: '0n',
  sint64: '0n',
  fixed64: '0n',
  sfixed64: '0n',
  bool: 'false',
  string: '""',
  bytes: 'new Uint8Array(0)'
}

const tag = (no: number, wireType: number) => no * 8 + wireType

/**
 * JS expression reading property `name` of `obj`. Names that exist on
 * Object.prototype (e.g. "toString") are read only as own properties, so a
 * missing field isn't mistaken for the inherited method.
 */
export function readProp(obj: string, name: string): string {
  const key = JSON.stringify(name)
  return name in Object.prototype ? `(Object.hasOwn(${obj}, ${key}) ? ${obj}[${key}] : undefined)` : `${obj}[${key}]`
}
const resolve = (ref: Thunk<MessageSchema<any, any>>) => (typeof ref === 'function' ? ref() : ref)

/** proto3 implicit presence: skip a field whose value equals the default. */
export function isSet(type: ScalarType, v: string): string {
  if (type === 'double' || type === 'float') return `${v} != null && ${v} !== 0`
  if (type === 'bytes') return `${v} != null && ${v}.length !== 0`
  return v // truthy check covers 0, 0n, "", false, null, undefined
}

export function compile<O, I>(root: MessageSchema<O, I>): Codec<O, I> {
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

  const writeScalar = (no: number, type: ScalarType, v: string) => `w.uint32(${tag(no, WIRE[type])}); w.${type}(${v});`
  const writeMessage = (no: number, ref: Thunk<MessageSchema<any, any>>, v: string) =>
    `w.uint32(${tag(no, 2)}); { const s = w.fork(); e${idOf(ref)}(w, ${v}); w.ldelim(s); }`
  const writeSingular = (def: ScalarDef | MessageDef, v: string) =>
    def.kind === 'scalar' ? writeScalar(def.no, def.type, v) : writeMessage(def.no, def.ref, v)
  const readSingular = (def: ScalarDef | MessageDef) =>
    def.kind === 'scalar' ? `r.${def.type}()` : `d${idOf(def.ref)}(r, r.end())`

  function genEncoder(schema: MessageSchema<any, any>, id: number): string {
    let out = `function e${id}(w, m) {\n  let v;\n`
    for (const [name, field] of Object.entries(schema.shape)) {
      const def: FieldDef = field.def
      out += `  v = ${readProp('m', name)};\n`
      switch (def.kind) {
        case 'scalar':
          if (def.label === 'implicit') {
            out += `  if (${isSet(def.type, 'v')}) { ${writeScalar(def.no, def.type, 'v')} }\n`
          } else if (def.label === 'optional') {
            out += `  if (v != null) { ${writeScalar(def.no, def.type, 'v')} }\n`
          } else if (def.packed && WIRE[def.type] !== 2) {
            out += `  if (v != null && v.length !== 0) { w.uint32(${tag(def.no, 2)}); const s = w.fork(); for (let i = 0; i < v.length; i++) w.${def.type}(v[i]); w.ldelim(s); }\n`
          } else {
            out += `  if (v != null) for (let i = 0; i < v.length; i++) { ${writeScalar(def.no, def.type, 'v[i]')} }\n`
          }
          break
        case 'message':
          out +=
            def.label === 'repeated'
              ? `  if (v != null) for (let i = 0; i < v.length; i++) { ${writeMessage(def.no, def.ref, 'v[i]')} }\n`
              : `  if (v != null) { ${writeMessage(def.no, def.ref, 'v')} }\n`
          break
        case 'map': {
          const writeValue =
            typeof def.value === 'string' ? writeScalar(2, def.value, 'x') : writeMessage(2, def.value, 'x')
          out += `  if (v != null) for (const [k, x] of v) { w.uint32(${tag(def.no, 2)}); const s = w.fork(); ${writeScalar(1, def.key, 'k')} ${writeValue} w.ldelim(s); }\n`
          break
        }
        case 'oneof':
          out += `  if (v != null) switch (v.case) {\n`
          for (const [c, cdef] of Object.entries(def.cases)) {
            out += `    case ${JSON.stringify(c)}: ${writeSingular(cdef, 'v.value')} break;\n`
          }
          out += `  }\n`
          break
      }
    }
    return out + '}\n'
  }

  function genDecoder(schema: MessageSchema<any, any>, id: number): string {
    const init: string[] = []
    const cases: string[] = []
    for (const [name, field] of Object.entries(schema.shape)) {
      const def: FieldDef = field.def
      const key = JSON.stringify(name)
      const f = `m[${key}]`
      switch (def.kind) {
        case 'scalar': {
          const read = `r.${def.type}()`
          if (def.label === 'repeated') {
            init.push(`${key}: []`)
            cases.push(`case ${tag(def.no, WIRE[def.type])}: ${f}.push(${read}); break;`)
            // Accept packed encoding regardless of how the field was declared.
            if (WIRE[def.type] !== 2) {
              cases.push(
                `case ${tag(def.no, 2)}: { const e = r.end(); while (r.pos < e) ${f}.push(${read}); if (r.pos !== e) throw new ProtoError("packed field overrun"); break; }`
              )
            }
          } else {
            init.push(`${key}: ${def.label === 'optional' ? 'undefined' : DEFAULT[def.type]}`)
            cases.push(`case ${tag(def.no, WIRE[def.type])}: ${f} = ${read}; break;`)
          }
          break
        }
        case 'message': {
          const read = `d${idOf(def.ref)}(r, r.end())`
          if (def.label === 'repeated') {
            init.push(`${key}: []`)
            cases.push(`case ${tag(def.no, 2)}: ${f}.push(${read}); break;`)
          } else {
            init.push(`${key}: undefined`)
            cases.push(`case ${tag(def.no, 2)}: ${f} = ${read}; break;`)
          }
          break
        }
        case 'map': {
          init.push(`${key}: new Map()`)
          let valueInit: string, valueCase: string, valueFinal: string
          if (typeof def.value === 'string') {
            valueInit = DEFAULT[def.value]
            valueCase = `case ${tag(2, WIRE[def.value])}: x = r.${def.value}(); break;`
            valueFinal = 'x'
          } else {
            const vid = idOf(def.value)
            valueInit = 'undefined'
            valueCase = `case ${tag(2, 2)}: x = d${vid}(r, r.end()); break;`
            valueFinal = `x === undefined ? d${vid}(r, r.pos) : x` // missing value -> empty message
          }
          cases.push(
            `case ${tag(def.no, 2)}: { const e = r.end(); let k = ${DEFAULT[def.key]}, x = ${valueInit}; ` +
              `while (r.pos < e) { const t = r.uint32(); switch (t) { case ${tag(1, WIRE[def.key])}: k = r.${def.key}(); break; ${valueCase} default: r.skip(t & 7); } } ` +
              `if (r.pos !== e) throw new ProtoError("map entry overrun"); ${f}.set(k, ${valueFinal}); break; }`
          )
          break
        }
        case 'oneof':
          init.push(`${key}: undefined`)
          for (const [c, cdef] of Object.entries(def.cases)) {
            const wt = cdef.kind === 'scalar' ? WIRE[cdef.type] : 2
            cases.push(
              `case ${tag(cdef.no, wt)}: ${f} = { case: ${JSON.stringify(c)}, value: ${readSingular(cdef)} }; break;`
            )
          }
          break
      }
    }
    return (
      `function d${id}(r, end) {\n` +
      `  const m = { ${init.join(', ')} };\n` +
      `  while (r.pos < end) {\n` +
      `    const t = r.uint32();\n` +
      `    switch (t) {\n${cases.map((c) => '      ' + c + '\n').join('')}` +
      `      default: r.skip(t & 7);\n` +
      `    }\n` +
      `  }\n` +
      `  if (r.pos !== end) throw new ProtoError("invalid protobuf data: message overruns its length");\n` +
      `  return m;\n` +
      `}\n`
    )
  }

  idOf(root)
  let source = ''
  // The queue grows while generating as nested message types are discovered.
  for (let i = 0; i < queue.length; i++) source += genEncoder(queue[i], i) + genDecoder(queue[i], i)
  source += 'return [e0, d0];'

  const [enc, dec] = new Function('ProtoError', source)(ProtoError) as [
    (w: Writer, v: unknown) => void,
    (r: Reader, end: number) => O
  ]

  const writer = new Writer()
  return {
    source,
    encode(value: I): Uint8Array {
      writer.reset()
      enc(writer, value)
      return writer.finish()
    },
    decode(bytes: Uint8Array | ArrayBuffer): O {
      const r = new Reader(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes))
      return dec(r, r.len)
    }
  }
}
