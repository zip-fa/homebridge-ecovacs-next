import type { TLSSocket } from 'node:tls';
import { Buffer } from 'node:buffer';
import { EventEmitter } from 'node:events';
import { connect } from 'node:tls';

/**
 * Just enough of MQTT 3.1.1 to hear what the robots push: connect, subscribe,
 * receive, keep alive, and reconnect when the connection drops.
 *
 * Events: 'message' (topic, payload), 'connected', 'disconnected' (reason)
 */

const CONNECT = 1;
const CONNACK = 2;
const PUBLISH = 3;
const PUBACK = 4;
const SUBSCRIBE = 8;
const PINGREQ = 12;

const KEEPALIVE_SECONDS = 120;
/** A handshake or broker that does not answer within this is given up on */
const CONNECT_TIMEOUT_MS = 30_000;
/**
 * Pings go every half keepalive, and the broker answers each. Silence for
 * longer than this means the connection is dead, even if TCP has not noticed
 */
const SILENCE_MS = KEEPALIVE_SECONDS * 1500;
/** A connection must last this long to count as working again */
const STABLE_MS = 60_000;
const RECONNECT_MS = [5_000, 15_000, 60_000];

export interface MqttOptions {
  host: string;
  port?: number;
  clientId: string;
  username: string;
  password: string;
}

function lengthPrefixed(text: string): Buffer {
  const bytes = Buffer.from(text, 'utf8');
  const length = Buffer.alloc(2);

  length.writeUInt16BE(bytes.length);

  return Buffer.concat([length, bytes]);
}

/** A packet: the fixed header byte, the remaining length, then the body */
export function packet(type: number, flags: number, body: Buffer): Buffer {
  const length: number[] = [];
  let remaining = body.length;

  do {
    let byte = remaining % 128;

    remaining = Math.floor(remaining / 128);

    if (remaining > 0) {
      byte |= 0x80;
    }

    length.push(byte);
  } while (remaining > 0);

  return Buffer.concat([Buffer.from([(type << 4) | flags, ...length]), body]);
}

/** Split complete packets off the front of a buffer; returns what is left over */
export function readPackets(
  buffer: Buffer,
  onPacket: (type: number, flags: number, body: Buffer) => void,
): Buffer {
  let offset = 0;

  while (offset + 2 <= buffer.length) {
    let length = 0;
    let multiplier = 1;
    let cursor = offset + 1;
    let byte: number;

    do {
      if (cursor >= buffer.length) {
        return buffer.subarray(offset);
      }

      byte = buffer[cursor++];
      length += (byte & 0x7f) * multiplier;
      multiplier *= 128;
    } while (byte & 0x80);

    if (cursor + length > buffer.length) {
      break;
    }

    onPacket(
      buffer[offset] >> 4,
      buffer[offset] & 0x0f,
      buffer.subarray(cursor, cursor + length),
    );
    offset = cursor + length;
  }

  return buffer.subarray(offset);
}

export class MqttClient extends EventEmitter {
  private socket?: TLSSocket;
  private topics = new Set<string>();
  private nextPacketId = 1;
  private pingTimer?: NodeJS.Timeout;
  private reconnectTimer?: NodeJS.Timeout;
  private watchdog?: NodeJS.Timeout;
  private connectedAt = 0;
  private failures = 0;
  private closed = false;
  private isConnected = false;

  constructor(private options: MqttOptions) {
    super();
  }

  get connected(): boolean {
    return this.isConnected;
  }

  start(): void {
    this.closed = false;
    this.open();
  }

  subscribe(topic: string): void {
    this.topics.add(topic);
    this.sendSubscribe(topic);
  }

  /** Reconnect with a new password, after the session was renewed */
  setPassword(password: string): void {
    this.options = { ...this.options, password };
    this.socket?.destroy();
  }

  stop(): void {
    this.closed = true;
    clearTimeout(this.reconnectTimer);
    this.socket?.destroy();
  }

  private open(): void {
    let buffer: Buffer = Buffer.alloc(0);
    // The broker's certificate is signed by Ecovacs' private CA, which it does
    // not send, so it cannot be verified against the public trust store
    const socket = connect({
      host: this.options.host,
      port: this.options.port ?? 8883,
      rejectUnauthorized: false,
    });

    // Until the broker accepts, and then whenever it falls silent, the
    // socket is dropped so the reconnect starts
    const watch = (ms: number) => {
      clearTimeout(this.watchdog);
      this.watchdog = setTimeout(() => socket.destroy(), ms);
    };

    this.socket = socket;
    watch(CONNECT_TIMEOUT_MS);
    socket.setKeepAlive(true, KEEPALIVE_SECONDS * 500);
    socket.on('secureConnect', () => socket.write(this.connectPacket()));
    socket.on('data', (data: Buffer) => {
      if (this.isConnected) {
        watch(SILENCE_MS);
      }

      try {
        buffer = readPackets(
          Buffer.concat([buffer, data]),
          (type, flags, body) => {
            if (type === CONNACK) {
              this.onConnack(body);
              watch(SILENCE_MS);
            } else if (type === PUBLISH) {
              this.onPublish(flags, body);
            }
          },
        );
      } catch (err) {
        // A malformed packet: start over on a fresh connection
        this.emit('disconnected', `bad packet: ${String(err)}`);
        socket.destroy();
      }
    });
    socket.on('error', (err) => this.emit('disconnected', err.message));
    socket.on('close', () => {
      clearInterval(this.pingTimer);
      clearTimeout(this.watchdog);

      if (this.socket === socket) {
        this.socket = undefined;
      }

      const wasConnected = this.isConnected;
      const stable = wasConnected && Date.now() - this.connectedAt > STABLE_MS;

      this.isConnected = false;

      if (wasConnected) {
        this.emit('disconnected', 'connection closed');
      }

      this.scheduleReconnect(stable);
    });
  }

  private connectPacket(): Buffer {
    const header = Buffer.concat([
      lengthPrefixed('MQTT'),
      // level 4 (3.1.1); username, password and clean session flags; keep alive
      Buffer.from([4, 0xc2, KEEPALIVE_SECONDS >> 8, KEEPALIVE_SECONDS & 0xff]),
    ]);
    const { clientId, username, password } = this.options;

    return packet(
      CONNECT,
      0,
      Buffer.concat([
        header,
        lengthPrefixed(clientId),
        lengthPrefixed(username),
        lengthPrefixed(password),
      ]),
    );
  }

  private onConnack(body: Buffer): void {
    const code = body[1];

    if (code !== 0) {
      this.emit('disconnected', `broker refused the connection (code ${code})`);
      this.socket?.destroy();

      return;
    }

    this.isConnected = true;
    this.connectedAt = Date.now();
    this.topics.forEach((topic) => this.sendSubscribe(topic));
    this.pingTimer = setInterval(
      () => this.socket?.write(packet(PINGREQ, 0, Buffer.alloc(0))),
      KEEPALIVE_SECONDS * 500,
    );
    this.emit('connected');
  }

  private onPublish(flags: number, body: Buffer): void {
    if (body.length < 2) {
      throw new Error('PUBLISH without a topic');
    }

    const topicLength = body.readUInt16BE(0);
    const topic = body.subarray(2, 2 + topicLength).toString('utf8');
    const qos = (flags >> 1) & 0x03;
    let offset = 2 + topicLength;

    if (qos > 0) {
      this.socket?.write(packet(PUBACK, 0, body.subarray(offset, offset + 2)));
      offset += 2;
    }

    this.emit('message', topic, body.subarray(offset));
  }

  private sendSubscribe(topic: string): void {
    if (!this.socket?.writable) {
      return;
    }

    const id = this.nextPacketId;

    this.nextPacketId = (id % 0xffff) + 1;
    const body = Buffer.concat([
      Buffer.from([id >> 8, id & 0xff]),
      lengthPrefixed(topic),
      Buffer.from([0]),
    ]);

    this.socket.write(packet(SUBSCRIBE, 2, body));
  }

  private scheduleReconnect(stable: boolean): void {
    if (this.closed) {
      return;
    }

    // A connection that held is tried again quickly; one that keeps failing,
    // or drops as soon as it is up, backs off
    this.failures = stable ? 0 : this.failures + 1;
    const delay =
      RECONNECT_MS[Math.min(this.failures, RECONNECT_MS.length - 1)];

    this.reconnectTimer = setTimeout(() => this.open(), delay);
  }
}
