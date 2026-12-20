/* eslint import/no-unused-modules: off */

// Screenshot fingerprints: the encoder writes a length-prefixed UTF-8 message into the red
// channel's lowest bit, and the decoder must read back exactly what was written.

import test from 'node:test'
import assert from 'node:assert/strict'

import { decodeSteg, encodeSteg } from '../../src/lib/snapshotSteg'

// RGBA pixel buffer of the given pixel count, filled with a non-trivial pattern so the LSB
// writes have something to overwrite.
const makePixels = (pixelCount: number): Uint8ClampedArray => {
  const data = new Uint8ClampedArray(pixelCount * 4)
  for (let i = 0; i < data.length; i += 1) data[i] = (i * 37) % 256
  return data
}

test('a fingerprint round-trips, including non-ASCII text', () => {
  const data = makePixels(4096)
  const message = '2026-12-20 17:44 UTC+1 · Sellfile Creator v1.0'
  encodeSteg(data, message)
  assert.equal(decodeSteg(data), message)
})

test('only the red channel lowest bit changes', () => {
  const original = makePixels(4096)
  const data = original.slice()
  encodeSteg(data, 'fingerprint')
  for (let i = 0; i < data.length; i += 1) {
    const delta = Math.abs(data[i]! - original[i]!)
    // Green, blue and alpha stay untouched; red moves by at most one.
    assert.ok(i % 4 === 0 ? delta <= 1 : delta === 0, `byte ${i} changed by ${delta}`)
  }
})

test('an image too small for the header is left as it is', () => {
  const original = makePixels(20)
  const data = original.slice()
  // Used to throw a RangeError, which inside the image onload left the snapshot hanging.
  assert.doesNotThrow(() => encodeSteg(data, 'fingerprint'))
  assert.deepEqual(data, original)
  assert.equal(decodeSteg(data), null)
})

test('a message longer than the image holds is truncated, not overflowed', () => {
  // 64 pixels hold 64 / 8 - 4 = 4 payload bytes.
  const data = makePixels(64)
  encodeSteg(data, 'abcdefgh')
  assert.equal(decodeSteg(data), 'abcd')
})

test('truncation never splits a character', () => {
  // 4 payload bytes: 'ab' (2 bytes) + '·' (2 bytes) fits, the next '·' does not.
  const data = makePixels(64)
  encodeSteg(data, 'ab··')
  assert.equal(decodeSteg(data), 'ab·')
  // 'a' + '·' + the first byte of '·' would be 4 bytes; the half character is dropped.
  const odd = makePixels(64)
  encodeSteg(odd, 'a··')
  assert.equal(decodeSteg(odd), 'a·')
})
