import { decode, first, message, nested, uint } from "./protobuf.js";

const start = 0xab;
const escape = 0xac;
const end = 0xad;
const frameLimit = 64 * 1024;

export function frame(payload) {
  const result = [start];
  for (const byte of payload) {
    if (byte === start || byte === escape || byte === end) result.push(escape);
    result.push(byte);
  }
  return Uint8Array.from([...result, end]);
}

export function frameDecoder(onFrame) {
  let buffer;
  let escaped = false;
  return (chunk) => {
    for (const byte of chunk) {
      if (!escaped && byte === start) {
        buffer = [];
      } else if (buffer && !escaped && byte === end) {
        const response = Uint8Array.from(buffer);
        buffer = undefined;
        onFrame(response);
      } else if (buffer && !escaped && byte === escape) {
        escaped = true;
      } else if (buffer) {
        buffer.push(byte);
        escaped = false;
        if (buffer.length > frameLimit) buffer = undefined;
      }
    }
  };
}

const errorMessages = [
  "機器が操作を拒否しました。",
  "キーボードで Studio をアンロックしてください。",
  "このファームウェアは操作に対応していません。",
  "機器が要求を読み取れませんでした。",
  "機器が応答を生成できませんでした。",
];

export class StudioSerial {
  #port;
  #writer;
  #reader;
  #reading;
  #pending = new Map();
  #nextId = 0;
  #closed = false;

  constructor(port, { onNotification, onDisconnect }) {
    this.#port = port;
    this.#writer = port.writable.getWriter();
    this.#reader = port.readable.getReader();

    const readChunk = frameDecoder((payload) => {
      const envelope = decode(payload);
      if (envelope.has(2)) {
        onNotification(nested(envelope, 2));
        return;
      }
      const response = nested(envelope, 1);
      const pending = this.#pending.get(first(response, 1));
      if (!pending) return;

      if (response.has(2)) {
        const error = first(nested(response, 2), 2, 0);
        pending.reject(Object.assign(new Error(errorMessages[error] ?? errorMessages[0]), { refused: error === 0 }));
      } else if (response.has(pending.subsystem)) {
        pending.resolve(nested(response, pending.subsystem));
      } else {
        pending.reject(new Error("機器から予期しない応答がありました。"));
      }
    });

    this.#reading = this.#read(readChunk).then(() => {
      this.#rejectPending();
      if (!this.#closed) onDisconnect();
    });
  }

  async #read(readChunk) {
    try {
      for (;;) {
        const { value, done } = await this.#reader.read();
        if (done) break;
        readChunk(value);
      }
    } catch {
      // A failed reader invalidates this session. The user can reconnect.
    } finally {
      this.#reader.releaseLock();
    }
  }

  async request(subsystem, data, timeout = this.requestTimeout) {
    if (this.#closed) throw new Error("機器との接続が切れました。");
    const id = ++this.#nextId;
    let timer;
    const result = new Promise((resolve, reject) => {
      this.#pending.set(id, { resolve, reject, subsystem });
      timer = setTimeout(() => {
        reject(Object.assign(new Error("機器からの応答がタイムアウトしました。"), { timedOut: true }));
      }, timeout);
    });

    try {
      const payload = [...uint(1, id), ...message(subsystem, data)];
      const write = this.#writer.write(frame(payload));
      const [response] = await Promise.all([result, write]);
      return response;
    } finally {
      clearTimeout(timer);
      this.#pending.delete(id);
    }
  }

  get requestTimeout() {
    return this.#port.requestTimeout ?? 6000;
  }

  #rejectPending() {
    for (const pending of this.#pending.values()) {
      pending.reject(new Error("機器との接続が切れました。"));
    }
  }

  async close() {
    if (this.#closed) return;
    this.#closed = true;
    this.#rejectPending();
    await Promise.allSettled([this.#reader.cancel(), this.#writer.abort(), this.#reading]);
    this.#writer.releaseLock();
    await this.#port.close();
  }
}
