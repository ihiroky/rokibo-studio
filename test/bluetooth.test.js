import assert from "node:assert/strict";
import test from "node:test";
import { StudioBluetoothPort } from "../src/bluetooth.js";
import { decode, first, message, uint } from "../src/protobuf.js";
import { frame, frameDecoder, StudioSerial } from "../src/serial.js";

test("Bluetooth transports framed requests and fragmented indications, then closes on disconnect", async () => {
  const device = new EventTarget();
  const characteristic = new EventTarget();
  const writeSizes = [];
  let notificationsStarted = false;
  let disconnected = false;
  const receive = frameDecoder((bytes) => {
    const request = decode(bytes);
    assert.equal(request.has(5), true);
    const id = first(request, 1);
    if (id !== 1) return;
    const response = frame(message(1, [...uint(1, id), ...message(5, uint(3, 4))]));
    for (const part of [response.subarray(0, 3), response.subarray(3)]) {
      characteristic.value = new DataView(part.buffer, part.byteOffset, part.byteLength);
      characteristic.dispatchEvent(new Event("characteristicvaluechanged"));
    }
  });
  characteristic.startNotifications = async () => { notificationsStarted = true; };
  characteristic.writeValueWithResponse = async (bytes) => {
    assert.equal(notificationsStarted, true);
    writeSizes.push(bytes.length);
    receive(bytes);
  };
  device.gatt = {
    connected: false,
    async connect() { this.connected = true; return this; },
    async getPrimaryService(uuid) {
      assert.equal(uuid, "00000000-0196-6107-c967-c5cfb1c2482a");
      return {
        async getCharacteristic(id) {
          assert.equal(id, "00000001-0196-6107-c967-c5cfb1c2482a");
          return characteristic;
        },
      };
    },
    disconnect() {
      this.connected = false;
      device.dispatchEvent(new Event("gattserverdisconnected"));
    },
  };
  const port = new StudioBluetoothPort(device);
  await port.open();
  const serial = new StudioSerial(port, { onDisconnect: () => { disconnected = true; } });
  try {
    const reply = await serial.request(5, message(1, new Uint8Array(48).fill(0xab)));
    assert.equal(first(reply, 3), 4);
    assert.ok(writeSizes.length > 1);
    assert.ok(writeSizes.every((size) => size <= 20));
    const pending = serial.request(5, []);
    device.gatt.disconnect();
    await assert.rejects(pending, /接続が切れました/);
    assert.equal(disconnected, true);
  } finally {
    await serial.close();
  }
});
