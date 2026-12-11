const wrap = (value: bigint) => BigInt.asUintN(64, value)
const rotate = (value: bigint, bits: bigint) =>
  wrap(value << bits) | (value >> (64n - bits))
const encoder = new TextEncoder()

export function fingerprint(...values: string[]) {
  let a = 0x736f6d6570736575n
  let b = 0x646f72616e646f6dn
  let c = 0x6c7967656e657261n
  let d = 0x7465646279746573n

  function round() {
    a = wrap(a + b)
    c = wrap(c + d)
    b = rotate(b, 13n) ^ a
    d = rotate(d, 16n) ^ c
    a = rotate(a, 32n)
    c = wrap(c + b)
    a = wrap(a + d)
    b = rotate(b, 17n) ^ c
    d = rotate(d, 21n) ^ a
    c = rotate(c, 32n)
  }

  function write(word: bigint) {
    d ^= word
    round()
    a ^= word
  }

  // Rust's DefaultHasher uses SipHash-1-3 and prefixes each byte slice with its length.
  const slices = values.map((value) => encoder.encode(value))
  const size = slices.reduce((total, bytes) => total + 8 + bytes.length, 0)
  const buffer = new Uint8Array(size)
  const view = new DataView(buffer.buffer)
  let offset = 0
  for (const bytes of slices) {
    view.setBigUint64(offset, BigInt(bytes.length), true)
    buffer.set(bytes, offset + 8)
    offset += 8 + bytes.length
  }
  offset = 0
  for (; offset + 8 <= size; offset += 8) write(view.getBigUint64(offset, true))
  let tail = BigInt(size % 256) << 56n
  for (let index = offset; index < size; index++)
    tail |= BigInt(buffer[index]) << BigInt((index - offset) * 8)
  write(tail)
  c ^= 255n
  round()
  round()
  round()
  return (a ^ b ^ c ^ d).toString()
}
