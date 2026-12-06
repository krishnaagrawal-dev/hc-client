import { describe, expect, it } from 'vitest';
import { FrameDecoder, FrameKind, HEADER_BYTES, MAX_PAYLOAD, encodeFrame, readSize, readU32le, size, u32le } from '../../src/frames.js';
import { LineDecoder, utf8 } from '../../src/lines.js';

describe('encodeFrame', () => {
  it('writes channel u32 LE, kind u8, length u32 LE, then the payload', () => {
    const frame = encodeFrame(0x01020304, FrameKind.RESIZE, new Uint8Array([9, 8, 7]));
    expect([...frame]).toEqual([4, 3, 2, 1, 3, 3, 0, 0, 0, 9, 8, 7]);
  });

  it('refuses payloads over 16 MiB', () => {
    expect(() => encodeFrame(1, 0, new Uint8Array(MAX_PAYLOAD + 1))).toThrow(RangeError);
  });
});

describe('FrameDecoder', () => {
  const frames = [
    encodeFrame(0, FrameKind.DATA, utf8('{"jsonrpc":"2.0","id":1,"result":{}}')),
    encodeFrame(7, FrameKind.DATA, utf8('héllo ✓')),
    encodeFrame(7, FrameKind.CLOSE, new Uint8Array(0)),
    encodeFrame(3, FrameKind.SIZE_CONTROL, new Uint8Array([80, 0, 24, 0, 1])),
  ];
  const all = new Uint8Array(frames.reduce((n, f) => n + f.length, 0));
  frames.reduce((at, f) => (all.set(f, at), at + f.length), 0);

  it('decodes frames split at every possible byte boundary', () => {
    for (let split = 0; split <= all.length; split++) {
      const d = new FrameDecoder();
      const out = [...d.push(all.slice(0, split)), ...d.push(all.slice(split))];
      expect(out.map((f) => [f.channel, f.kind, f.payload.length])).toEqual([
        [0, 0, frames[0]!.length - HEADER_BYTES],
        [7, 0, utf8('héllo ✓').length],
        [7, 2, 0],
        [3, 7, 5],
      ]);
      expect(d.pending).toBe(0);
    }
  });

  it('decodes a byte-at-a-time stream', () => {
    const d = new FrameDecoder();
    const out = [];
    for (const b of all) out.push(...d.push(new Uint8Array([b])));
    expect(out).toHaveLength(4);
    expect(new TextDecoder().decode(out[1]!.payload)).toBe('héllo ✓');
  });

  it('rejects a header announcing more than 16 MiB', () => {
    const header = new Uint8Array(HEADER_BYTES);
    new DataView(header.buffer).setUint32(5, MAX_PAYLOAD + 1, true);
    expect(() => new FrameDecoder().push(header)).toThrow(/exceeds/);
  });

  it('keeps payloads valid after later pushes', () => {
    const d = new FrameDecoder();
    const [first] = d.push(encodeFrame(1, 0, new Uint8Array([1, 2, 3])));
    d.push(encodeFrame(1, 0, new Uint8Array([4, 5, 6])));
    expect([...first!.payload]).toEqual([1, 2, 3]);
  });
});

describe('helpers', () => {
  it('round-trips u32 and sizes', () => {
    expect(readU32le(u32le(262144))).toBe(262144);
    expect(readSize(size(132, 43))).toEqual({ cols: 132, rows: 43 });
  });
});

describe('LineDecoder', () => {
  it('joins a multi-byte character split across chunks', () => {
    const bytes = utf8('{"t":"✓ done"}\n{"t":"next"}\n');
    const d = new LineDecoder();
    const out = [...d.push(bytes.slice(0, 7)), ...d.push(bytes.slice(7, 8)), ...d.push(bytes.slice(8))];
    expect(out).toEqual(['{"t":"✓ done"}', '{"t":"next"}']);
  });

  it('holds a partial line until its newline', () => {
    const d = new LineDecoder();
    expect(d.push(utf8('{"a":'))).toEqual([]);
    expect(d.push(utf8('1}\n'))).toEqual(['{"a":1}']);
  });

  it('takeLine returns the first line and the framed bytes after it', () => {
    const d = new LineDecoder();
    expect(d.takeLine(utf8('{"id":0'))).toBeUndefined();
    const taken = d.takeLine(new Uint8Array([...utf8(',"result":{}}\n'), 1, 2, 3]));
    expect(taken?.line).toBe('{"id":0,"result":{}}');
    expect([...taken!.rest]).toEqual([1, 2, 3]);
  });
});
