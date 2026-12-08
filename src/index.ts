import * as s from './schema.ts'
import { compile } from './compile.ts'

export const pb = {
  double: s.double,
  float: s.float,
  int32: s.int32,
  uint32: s.uint32,
  sint32: s.sint32,
  fixed32: s.fixed32,
  sfixed32: s.sfixed32,
  int64: s.int64,
  uint64: s.uint64,
  sint64: s.sint64,
  fixed64: s.fixed64,
  sfixed64: s.sfixed64,
  bool: s.bool,
  string: s.string,
  bytes: s.bytes,
  enum: s.enumField,
  message: s.message,
  map: s.map,
  oneof: s.oneof,
  compile
}

// Type helpers live on the same name, so `pb.Infer<typeof User>` works like `z.infer`.
export declare namespace pb {
  type Infer<T extends s.MessageSchema<any, any>> = s.Infer<T>
  type Input<T extends s.MessageSchema<any, any>> = s.Input<T>
  type MessageSchema<O = any, I = O> = s.MessageSchema<O, I>
}

export { MessageSchema, Field, ScalarField, MessageField } from './schema.ts'
export type { Infer, Input, ScalarType, ScalarTypes, MapKeyType } from './schema.ts'
export type { Codec } from './compile.ts'
export { Reader, Writer, ProtoError } from './wire.ts'
