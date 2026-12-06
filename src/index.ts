// Browser-safe entry: no Node imports. Node transports live in `./node`.

export { HcClient, PROTOCOL_GENERATION, type CallOptions, type ClientOptions } from './client.js';
export { TerminalStream, type AttachOptions, type AttachParams, type CloseReason, type StreamEvent } from './attach.js';
export {
  EventSubscription,
  TerminalWatcher,
  applyEvent,
  type EventType,
  type HcEvent,
  type Notification,
  type SubscribeParams,
} from './events.js';
export { HcConnectionError, HcError, HcProtocolError, isHcError } from './errors.js';
export {
  FrameDecoder,
  FrameKind,
  HEADER_BYTES,
  INITIAL_CREDIT,
  MAX_PAYLOAD,
  encodeFrame,
  type Frame,
} from './frames.js';
export { openWebSocket, webSocketTransport, type Transport } from './transport.js';
export * from './generated/api.js';
