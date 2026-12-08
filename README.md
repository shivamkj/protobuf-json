# protobuf-json

Declare protobuf messages in TypeScript, Zod-style, and get compiled encode/decode
functions (codegen like fast-json-stringify). No `.proto` files, no build step.

```ts
import { pb } from 'protobuf-json'

const User = pb.message({
  id: pb.uint64(1),
  name: pb.string(2),
  email: pb.string(3).optional(),
  tags: pb.string(4).repeated(),
  address: pb.message(5, Address),
  attrs: pb.map(6, 'string', 'int32'),
  contact: pb.oneof({ phone: pb.string(7), userId: pb.int64(8) })
})
type User = pb.Infer<typeof User>

const bytes = User.encode({ id: 1n, name: 'Ada' }) // Uint8Array
const user = User.decode(bytes) // User
const { encode, decode } = pb.compile(User) // explicit compile
```

## Type mapping

| proto                                                   | TypeScript                                  |
| ------------------------------------------------------- | ------------------------------------------- |
| double, float, int32, uint32, sint32, fixed32, sfixed32 | `number`                                    |
| int64, uint64, sint64, fixed64, sfixed64                | `bigint`                                    |
| bool / string / bytes                                   | `boolean` / `string` / `Uint8Array`         |
| enum (`pb.enum(n, MyEnum)`)                             | the enum's number values                    |
| message field                                           | `T \| undefined`                            |
| `.optional()`                                           | `T \| undefined` (proto3 explicit presence) |
| `.repeated()`                                           | `T[]` (numeric types packed by default)     |
| `pb.map(n, key, value)`                                 | `Map<K, V>`                                 |
| `pb.oneof({...})`                                       | `{ case: "name"; value: T } \| undefined`   |

Decoding fills in proto3 defaults (`0`, `""`, `[]`, ...). Encoding accepts any
subset of fields and skips default values, as proto3 does.

## JSON or binary: one switch

Every schema also speaks the [proto3 JSON mapping](https://protobuf.dev/programming-guides/json/).
Your TypeScript values are the same in both formats (`bigint`, `Map`, `Uint8Array`, `{ case, value }`).
Only the bytes on the wire change, so you can switch formats without touching app code:

```ts
pb.configure({ format: 'json' }) // or set globalThis.__PB_FORMAT__ = 'json' (e.g. from the browser console)

const res = await fetch('/api/user', {
  method: 'POST',
  headers: { 'content-type': User.contentType }, // application/json | application/x-protobuf
  body: User.encode(user) // always a Uint8Array; JSON comes back as UTF-8 bytes
})
const saved = User.decode(new Uint8Array(await res.arrayBuffer())) // auto-detects JSON vs binary
```

Order of precedence, from highest to lowest:

1. per call: `User.encode(v, { format: 'json' })`
2. per message: `pb.message({ ... }, { format: 'json' })`
3. global: `pb.configure({ format })` / `globalThis.__PB_FORMAT__`, which are the same setting
4. default: `'binary'`

`decode()` ignores the setting: input starting with `{` is parsed as JSON, anything else as protobuf.
(As protobuf, a leading `0x7B` would be a deprecated group tag.) Strings are always JSON.
JSON must start with `{` exactly: no leading whitespace or BOM.

For a fixed format, call it directly: `encodeBinary` / `decodeBinary`, and `encodeJSON` (returns a string) /
`decodeJSON` (takes a string or an already parsed object, e.g. from `res.json()`).

| TypeScript                        | JSON                                               |
| --------------------------------- | -------------------------------------------------- |
| `bigint` (64-bit types)           | decimal string `"123"`                             |
| `Uint8Array`                      | base64 string (URL-safe and unpadded are accepted) |
| enum                              | value name `"ADMIN"` (unknown values stay numbers) |
| `NaN`, `Infinity`                 | `"NaN"`, `"Infinity"`, `"-Infinity"`               |
| `Map<K, V>`                       | object; keys become strings                        |
| oneof `{ case: 'phone', value }`  | `"phone": value`, on the message itself            |
| default values (`0`, `""`, `[]`…) | omitted, as in binary                              |

Field names are the TypeScript keys as written (not converted to snake_case), so oneof case names
must not clash with other field names. When decoding, `null` means "not set", unknown fields are
skipped, and numbers may also come as strings (as the spec allows). Invalid input throws `ProtoError`.
Output for the same message matches protobufjs's `toJSON` exactly (checked in `npm test`).

## Recursive messages

```ts
interface TreeNode {
  label: string
  children: TreeNode[]
}
const TreeNode: pb.MessageSchema<TreeNode> = pb.message({
  label: pb.string(1),
  children: pb.message(2, () => TreeNode).repeated()
})
```

## Notes

- Uses `new Function` for codegen, so it won't run where eval is blocked
  (Cloudflare Workers, strict CSP pages).
- Encoding trusts the TypeScript types; it doesn't validate values at runtime. JSON decoding does validate.
- proto2 features (required, defaults, extensions, groups) aren't supported; groups are skipped on decode.

`npm test` cross-checks wire compatibility (binary and JSON) against protobufjs in both directions.
