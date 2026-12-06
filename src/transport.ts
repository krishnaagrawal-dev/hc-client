/**
 * A byte pipe to herdr-core. The client is transport-agnostic: Node gives a
 * Unix socket or an `hc connect` child process (see `@…/hc-client/node`); a
 * browser gives a WebSocket to a relay. Implement this to bring your own.
 */
export interface Transport {
  /** Send bytes, in order. */
  write(bytes: Uint8Array): void;
  /** Close the pipe. Must eventually call `onClose`. */
  close(): void;
  /**
   * Register the receivers. Called once, before the first `write`. Deliver
   * bytes in order; call `onClose` once when the pipe ends (with an error if
   * it failed).
   */
  listen(onData: (bytes: Uint8Array) => void, onClose: (error?: Error) => void): void;
}

/**
 * A transport over a browser (or Node 22+) `WebSocket` that carries the raw
 * hc byte stream in binary messages, as a relay such as hc-gateway serves it.
 * The socket must already be open.
 */
export function webSocketTransport(ws: WebSocket): Transport {
  ws.binaryType = 'arraybuffer';
  return {
    write(bytes) {
      ws.send(bytes);
    },
    close() {
      ws.close();
    },
    listen(onData, onClose) {
      ws.addEventListener('message', (ev) => {
        if (ev.data instanceof ArrayBuffer) onData(new Uint8Array(ev.data));
        else if (typeof ev.data === 'string') onData(new TextEncoder().encode(ev.data));
      });
      ws.addEventListener('close', (ev) => {
        onClose(ev.wasClean ? undefined : new Error(`websocket closed: ${ev.code} ${ev.reason}`));
      });
    },
  };
}

/**
 * Opens a WebSocket and resolves once it is open. Works in browsers and in
 * Node 22+ (global `WebSocket`).
 */
export function openWebSocket(url: string, protocols?: string | string[]): Promise<Transport> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, protocols);
    const onError = () => reject(new Error(`websocket to ${url} failed`));
    ws.addEventListener('error', onError, { once: true });
    ws.addEventListener(
      'open',
      () => {
        ws.removeEventListener('error', onError);
        resolve(webSocketTransport(ws));
      },
      { once: true },
    );
  });
}
