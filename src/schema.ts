// Zod-style schema builders. Each builder records a field number and wire type,
// and carries the TypeScript type of the field so messages can be inferred.

import { compile, type Codec } from './compile.ts'
import { checkFormat, CONTENT_TYPES, defaultFormat, type Format } from './format.ts'
import { compileJSON, type JsonCodec } from './json.ts'
import { ProtoError } from './wire.ts'

const utf8Encoder = new TextEncoder()
const utf8Decoder = new TextDecoder('utf-8', { fatal: true })

export interface ScalarTypes {
  double: number
  float: number
  int32: number
  uint32: number
  sint32: number
  fixed32: number
  sfixed32: number
  int64: bigint
  uint64: bigint
  sint64: bigint
  fixed64: bigint
  sfixed64: bigint
  bool: boolean
  string: string
  bytes: Uint8Array
}

export type ScalarType = keyof ScalarTypes
export type MapKeyType = Exclude<ScalarType, 'double' | 'float' | 'bytes'>
export type Thunk<T> = T | (() => T)

export interface ScalarDef {
  kind: 'scalar'
  no: number
  type: ScalarType
  label: 'implicit' | 'optional' | 'repeated'
  packed: boolean
  /** Enum fields only: value names, used by the JSON format. */
  enum?: Readonly<Record<string, number>>
}
export interface MessageDef {
  kind: 'message'
  no: number
  ref: Thunk<MessageSchema<any, any>>
  label: 'implicit' | 'repeated'
}
export interface MapDef {
  kind: 'map'
  no: number
  key: MapKeyType
  value: ScalarType | Thunk<MessageSchema<any, any>>
}
export interface OneofDef {
  kind: 'oneof'
  cases: Record<string, ScalarDef | MessageDef>
}
export type FieldDef = ScalarDef | MessageDef | MapDef | OneofDef

// ---------------------------------------------------------------------------
// Field classes. `_o` is the decoded (output) type, `_i` the accepted encode
// input type (kept in a function parameter so it is checked contravariantly).

export class Field<O, I = O> {
  declare readonly _o: O
  declare readonly _i: (input: I) => void
  readonly def: FieldDef
  constructor(def: FieldDef) {
    this.def = def
  }
}

export class ScalarField<T> extends Field<T> {
  declare readonly def: ScalarDef

  /** proto3 `optional`: explicit presence, decodes to `undefined` when absent. */
  optional(): Field<T | undefined> {
    return new Field({ ...this.def, label: 'optional' })
  }

  /** `repeated`. Numeric types are packed by default, as in proto3. */
  repeated(opts: { packed?: boolean } = {}): Field<T[]> {
    return new Field({ ...this.def, label: 'repeated', packed: opts.packed ?? this.def.packed })
  }
}

export class MessageField<O, I> extends Field<O | undefined, I | undefined> {
  declare readonly def: MessageDef

  repeated(): Field<O[], I[]> {
    return new Field({ ...this.def, label: 'repeated' })
  }
}

export type Shape = Record<string, Field<any, any>>

type Simplify<T> = { [K in keyof T]: T[K] } & {}
type InputOfField<F> = F extends { _i: (input: infer I) => void } ? I : never

export type OutputOf<S extends Shape> = { [K in keyof S]: S[K]['_o'] }
// Every proto3 field may be absent on the wire, so every input key is optional.
export type InputOf<S extends Shape> = { [K in keyof S]?: InputOfField<S[K]> }

export interface MessageOptions {
  /** Wire format `encode()` uses for this message, overriding the global default. */
  format?: Format
}

export interface EncodeOptions {
  /** Wire format for this call, overriding the message's and the global default. */
  format?: Format
}

export class MessageSchema<O = any, I = O> {
  declare readonly _output: O
  declare readonly _input: (input: I) => void
  private codec: Codec<O, I> | undefined
  private jsonCodec: JsonCodec<O, I> | undefined

  readonly shape: Shape
  readonly options: Readonly<MessageOptions>

  constructor(shape: Shape, options: MessageOptions = {}) {
    checkFormat(options.format)
    this.shape = shape
    this.options = options
    const seen = new Map<number, string>()
    const claim = (no: number, name: string) => {
      const prev = seen.get(no)
      if (prev !== undefined) throw new Error(`Field number ${no} is used by both "${prev}" and "${name}"`)
      seen.set(no, name)
    }
    // Oneof cases appear as top-level keys in JSON, so names must be unique too.
    const jsonNames = new Map<string, string>()
    const claimName = (jsonName: string, name: string) => {
      if (jsonName === '__proto__') throw new Error(`"__proto__" can't be used as a field name`)
      const prev = jsonNames.get(jsonName)
      if (prev !== undefined) throw new Error(`JSON name "${jsonName}" is used by both "${prev}" and "${name}"`)
      jsonNames.set(jsonName, name)
    }
    for (const [name, field] of Object.entries(shape)) {
      if (!(field instanceof Field)) throw new TypeError(`"${name}" is not a protobuf field`)
      if (name === '__proto__') throw new Error(`"__proto__" can't be used as a field name`)
      const def = field.def
      if (def.kind === 'oneof') {
        for (const [c, cdef] of Object.entries(def.cases)) {
          claim(cdef.no, `${name}.${c}`)
          claimName(c, `${name}.${c}`)
        }
      } else {
        claim(def.no, name)
        claimName(name, name)
      }
    }
  }

  /** Compiled binary codec, generated on first use and cached. */
  get codecs(): Codec<O, I> {
    return (this.codec ??= compile(this))
  }

  /** Compiled JSON codec, generated on first use and cached. */
  get jsonCodecs(): JsonCodec<O, I> {
    return (this.jsonCodec ??= compileJSON(this))
  }

  /** The format `encode()` uses: this message's `format` option, else the global default. */
  get format(): Format {
    return this.options.format ?? defaultFormat()
  }

  /** Content-Type matching `format`: `application/x-protobuf` or `application/json`. */
  get contentType(): string {
    return CONTENT_TYPES[this.format]
  }

  /**
   * Encodes with the current format (see `format`). JSON comes back as UTF-8
   * bytes, so the return type is the same either way.
   */
  encode(value: I, options?: EncodeOptions): Uint8Array {
    const format = options?.format ?? this.format
    if (format === 'json') return utf8Encoder.encode(this.jsonCodecs.encode(value))
    if (format !== 'binary') checkFormat(format)
    return this.codecs.encode(value)
  }

  /**
   * Decodes either format, whatever the current setting: input starting with
   * `{` is JSON, anything else binary protobuf. (As protobuf, a leading 0x7B
   * would be a deprecated group tag.) A string is always parsed as JSON.
   */
  decode(data: Uint8Array | ArrayBuffer | string): O {
    if (typeof data === 'string') return this.jsonCodecs.decode(data)
    const bytes = data instanceof Uint8Array ? data : new Uint8Array(data)
    if (bytes.length === 0 || bytes[0] !== 0x7b) return this.codecs.decode(bytes)
    let text: string
    try {
      text = utf8Decoder.decode(bytes)
    } catch {
      throw new ProtoError('invalid JSON: not valid UTF-8')
    }
    return this.jsonCodecs.decode(text)
  }

  encodeBinary(value: I): Uint8Array {
    return this.codecs.encode(value)
  }

  decodeBinary(bytes: Uint8Array | ArrayBuffer): O {
    return this.codecs.decode(bytes)
  }

  /** Proto3 JSON mapping, with the TypeScript keys as field names. */
  encodeJSON(value: I): string {
    return this.jsonCodecs.encode(value)
  }

  /** Accepts JSON text or an already parsed object (e.g. from `res.json()`). */
  decodeJSON(json: string | object): O {
    return this.jsonCodecs.decode(json)
  }
}

export type Infer<T extends MessageSchema<any, any>> = T['_output']
export type Input<T extends MessageSchema<any, any>> = InputOfField<{ _i: T['_input'] }>

// ---------------------------------------------------------------------------
// Builders

function checkFieldNumber(no: number): void {
  if (!Number.isInteger(no) || no < 1 || no > 536870911 || (no >= 19000 && no <= 19999)) {
    throw new RangeError(`Invalid field number ${no}`)
  }
}

const scalar =
  <K extends ScalarType>(type: K) =>
  (no: number): ScalarField<ScalarTypes[K]> => {
    checkFieldNumber(no)
    return new ScalarField({
      kind: 'scalar',
      no,
      type,
      label: 'implicit',
      packed: type !== 'string' && type !== 'bytes'
    })
  }

export const double = scalar('double')
export const float = scalar('float')
export const int32 = scalar('int32')
export const uint32 = scalar('uint32')
export const sint32 = scalar('sint32')
export const fixed32 = scalar('fixed32')
export const sfixed32 = scalar('sfixed32')
export const int64 = scalar('int64')
export const uint64 = scalar('uint64')
export const sint64 = scalar('sint64')
export const fixed64 = scalar('fixed64')
export const sfixed64 = scalar('sfixed64')
export const bool = scalar('bool')
export const string = scalar('string')
export const bytes = scalar('bytes')

/** Enum field. Accepts a TS `enum` or an `as const` object of numbers. */
export function enumField<E extends Record<string, string | number>>(
  no: number,
  values: E
): ScalarField<Extract<E[keyof E], number>> {
  checkFieldNumber(no)
  // TS numeric enums also hold reverse entries (`1: "ADMIN"`); keep name -> number only.
  const names: Record<string, number> = Object.create(null)
  for (const [name, n] of Object.entries(values)) if (typeof n === 'number') names[name] = n
  return new ScalarField({ kind: 'scalar', no, type: 'int32', label: 'implicit', packed: true, enum: names })
}

/**
 * `message(shape)` defines a message schema.
 * `message(no, Schema)` declares a field holding that message; pass `() => Schema`
 * for recursive or not-yet-defined messages.
 */
export function message<S extends Shape>(
  shape: S,
  options?: MessageOptions
): MessageSchema<Simplify<OutputOf<S>>, Simplify<InputOf<S>>>
export function message<O, I>(no: number, schema: Thunk<MessageSchema<O, I>>): MessageField<O, I>
export function message(a: number | Shape, b?: Thunk<MessageSchema<any, any>> | MessageOptions): unknown {
  if (typeof a === 'number') {
    checkFieldNumber(a)
    if (b === undefined) throw new TypeError('message(no, schema) needs a schema')
    return new MessageField({ kind: 'message', no: a, ref: b as Thunk<MessageSchema<any, any>>, label: 'implicit' })
  }
  return new MessageSchema(a, b as MessageOptions | undefined)
}

type MsgOut<V> = V extends MessageSchema<infer O, any> ? O : V extends () => MessageSchema<infer O, any> ? O : never
type MsgIn<V> = V extends MessageSchema<any, infer I> ? I : V extends () => MessageSchema<any, infer I> ? I : never
type MapValueOut<V> = V extends ScalarType ? ScalarTypes[V] : MsgOut<V>
type MapValueIn<V> = V extends ScalarType ? ScalarTypes[V] : MsgIn<V>

/** `map<K, V>` field. Decodes to a JS `Map`. */
export function map<K extends MapKeyType, V extends ScalarType | Thunk<MessageSchema<any, any>>>(
  no: number,
  key: K,
  value: V
): Field<Map<ScalarTypes[K], MapValueOut<V>>, Map<ScalarTypes[K], MapValueIn<V>>> {
  checkFieldNumber(no)
  return new Field({ kind: 'map', no, key, value })
}

type OneofCase = ScalarField<any> | MessageField<any, any>
type OneofOut<C extends Record<string, OneofCase>> = {
  [K in keyof C & string]: { case: K; value: Exclude<C[K]['_o'], undefined> }
}[keyof C & string]
type OneofIn<C extends Record<string, OneofCase>> = {
  [K in keyof C & string]: { case: K; value: Exclude<InputOfField<C[K]>, undefined> }
}[keyof C & string]

/** `oneof`: decodes to `{ case: "name", value }` or `undefined` when none is set. */
export function oneof<C extends Record<string, OneofCase>>(
  cases: C
): Field<OneofOut<C> | undefined, OneofIn<C> | undefined> {
  const defs: Record<string, ScalarDef | MessageDef> = {}
  for (const [name, f] of Object.entries(cases)) {
    const def = f.def
    if ((def.kind !== 'scalar' && def.kind !== 'message') || def.label !== 'implicit') {
      throw new TypeError(`oneof case "${name}" must be a plain scalar, enum or message field`)
    }
    defs[name] = def
  }
  return new Field({ kind: 'oneof', cases: defs })
}
