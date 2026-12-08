// Zod-style schema builders. Each builder records a field number and wire type,
// and carries the TypeScript type of the field so messages can be inferred.

import { compile, type Codec } from './compile.ts'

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

export class MessageSchema<O = any, I = O> {
  declare readonly _output: O
  declare readonly _input: (input: I) => void
  private codec: Codec<O, I> | undefined

  readonly shape: Shape

  constructor(shape: Shape) {
    this.shape = shape
    const seen = new Map<number, string>()
    const claim = (no: number, name: string) => {
      const prev = seen.get(no)
      if (prev !== undefined) throw new Error(`Field number ${no} is used by both "${prev}" and "${name}"`)
      seen.set(no, name)
    }
    for (const [name, field] of Object.entries(shape)) {
      if (!(field instanceof Field)) throw new TypeError(`"${name}" is not a protobuf field`)
      if (name === '__proto__') throw new Error(`"__proto__" can't be used as a field name`)
      const def = field.def
      if (def.kind === 'oneof') {
        for (const [c, cdef] of Object.entries(def.cases)) claim(cdef.no, `${name}.${c}`)
      } else {
        claim(def.no, name)
      }
    }
  }

  /** Compiled codec, generated on first use and cached. */
  get codecs(): Codec<O, I> {
    return (this.codec ??= compile(this))
  }

  encode(value: I): Uint8Array {
    return this.codecs.encode(value)
  }

  decode(bytes: Uint8Array | ArrayBuffer): O {
    return this.codecs.decode(bytes)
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
  _values: E
): ScalarField<Extract<E[keyof E], number>> {
  checkFieldNumber(no)
  return new ScalarField({ kind: 'scalar', no, type: 'int32', label: 'implicit', packed: true })
}

/**
 * `message(shape)` defines a message schema.
 * `message(no, Schema)` declares a field holding that message; pass `() => Schema`
 * for recursive or not-yet-defined messages.
 */
export function message<S extends Shape>(shape: S): MessageSchema<Simplify<OutputOf<S>>, Simplify<InputOf<S>>>
export function message<O, I>(no: number, schema: Thunk<MessageSchema<O, I>>): MessageField<O, I>
export function message(a: number | Shape, b?: Thunk<MessageSchema<any, any>>): unknown {
  if (typeof a === 'number') {
    checkFieldNumber(a)
    if (b === undefined) throw new TypeError('message(no, schema) needs a schema')
    return new MessageField({ kind: 'message', no: a, ref: b, label: 'implicit' })
  }
  return new MessageSchema(a)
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
