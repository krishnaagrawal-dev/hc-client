// Newline-delimited JSON over bytes that may split anywhere, including inside
// a multi-byte UTF-8 character. Used for plain mode and for event channels.

import { concat } from './frames.js';

const NL = 0x0a;

export class LineDecoder {
  private buf: Uint8Array = new Uint8Array(0);
  private readonly text = new TextDecoder();

  /** Returns every complete line (without its newline) now available. */
  push(chunk: Uint8Array): string[] {
    this.buf = this.buf.length === 0 ? chunk : concat(this.buf, chunk);
    const lines: string[] = [];
    let start = 0;
    for (let i = 0; i < this.buf.length; i++) {
      if (this.buf[i] === NL) {
        lines.push(this.text.decode(this.buf.subarray(start, i)));
        start = i + 1;
      }
    }
    this.buf = start === 0 ? this.buf : this.buf.slice(start);
    return lines;
  }

  /**
   * Splits at the first complete line: returns it and whatever bytes follow.
   * Used once, to take the `hello` reply in plain mode before the connection
   * turns framed.
   */
  takeLine(chunk: Uint8Array): { line: string; rest: Uint8Array } | undefined {
    this.buf = this.buf.length === 0 ? chunk : concat(this.buf, chunk);
    const at = this.buf.indexOf(NL);
    if (at < 0) return undefined;
    const line = this.text.decode(this.buf.subarray(0, at));
    const rest = this.buf.slice(at + 1);
    this.buf = new Uint8Array(0);
    return { line, rest };
  }
}

const encoder = new TextEncoder();
export function utf8(text: string): Uint8Array {
  return encoder.encode(text);
}
