// Framed mode: `[channel u32 LE][kind u8][len u32 LE][payload]`.
// Channel 0 carries JSON-RPC both ways; attach and event streams get their own
// channels. Mirrors herdr-core's crates/herdr-core/src/wire.rs.

/** Frame kinds, as herdr-core numbers them. */
export const FrameKind = {
  /** Channel 0: one JSON-RPC message. Other channels: stream bytes. */
  DATA: 0,
  /** u32 LE: bytes the receiver consumed; the sender may send that many more. */
  CREDIT: 1,
  /** The channel is over. From the core: a JSON reason. From a client: empty. */
  CLOSE: 2,
  /** u16 LE cols, u16 LE rows. Viewer to core, and core to an observer that asked. */
  RESIZE: 3,
  /** Viewer to core: 1 gained focus, 0 lost it. */
  FOCUS: 4,
  /** Viewer to core: JSON display facts (`Display`). */
  FACTS: 5,
  /** Viewer to core: terminal-generated reply bytes, not human activity. */
  AUTOMATIC_INPUT: 6,
  /** Core to viewer: u16 LE cols, u16 LE rows, u8 flags (bit 0: this viewer leads). */
  SIZE_CONTROL: 7,
} as const;
export type FrameKind = (typeof FrameKind)[keyof typeof FrameKind];

/** Bytes in a frame header. */
export const HEADER_BYTES = 9;
/** Largest payload herdr-core accepts or sends. */
export const MAX_PAYLOAD = 16 << 20;
/** Credit a stream starts with before the receiver acknowledges anything. */
export const INITIAL_CREDIT = 256 * 1024;

export interface Frame {
  channel: number;
  kind: number;
  payload: Uint8Array;
}

export function encodeFrame(channel: number, kind: number, payload: Uint8Array = new Uint8Array(0)): Uint8Array {
  if (payload.length > MAX_PAYLOAD) {
    throw new RangeError(`frame payload of ${payload.length} bytes exceeds ${MAX_PAYLOAD}`);
  }
  const out = new Uint8Array(HEADER_BYTES + payload.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, channel >>> 0, true);
  view.setUint8(4, kind);
  view.setUint32(5, payload.length, true);
  out.set(payload, HEADER_BYTES);
  return out;
}

export function u32le(n: number): Uint8Array {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, n >>> 0, true);
  return out;
}

export function readU32le(bytes: Uint8Array, at = 0): number {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(at, true);
}

export function size(cols: number, rows: number): Uint8Array {
  const out = new Uint8Array(4);
  const view = new DataView(out.buffer);
  view.setUint16(0, cols, true);
  view.setUint16(2, rows, true);
  return out;
}

export function readSize(bytes: Uint8Array): { cols: number; rows: number } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { cols: view.getUint16(0, true), rows: view.getUint16(2, true) };
}

/**
 * Turns a byte stream into frames. Bytes may arrive split anywhere; `push`
 * returns every frame that is now complete and keeps the rest.
 */
export class FrameDecoder {
  private buf: Uint8Array = new Uint8Array(0);

  push(chunk: Uint8Array): Frame[] {
    this.buf = this.buf.length === 0 ? chunk : concat(this.buf, chunk);
    const frames: Frame[] = [];
    let at = 0;
    while (this.buf.length - at >= HEADER_BYTES) {
      const view = new DataView(this.buf.buffer, this.buf.byteOffset + at, HEADER_BYTES);
      const channel = view.getUint32(0, true);
      const kind = view.getUint8(4);
      const len = view.getUint32(5, true);
      if (len > MAX_PAYLOAD) {
        throw new RangeError(`frame of ${len} bytes exceeds ${MAX_PAYLOAD}`);
      }
      if (this.buf.length - at < HEADER_BYTES + len) break;
      // Copy so a caller can keep the payload after the buffer is reused.
      const payload = this.buf.slice(at + HEADER_BYTES, at + HEADER_BYTES + len);
      frames.push({ channel, kind, payload });
      at += HEADER_BYTES + len;
    }
    this.buf = at === this.buf.length ? new Uint8Array(0) : this.buf.slice(at);
    return frames;
  }

  /** Bytes held for an incomplete frame. */
  get pending(): number {
    return this.buf.length;
  }
}

export function concat(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}
