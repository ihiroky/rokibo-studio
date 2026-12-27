// ZMK Studio RPC over the standard Studio GATT service.
const serviceUuid = "00000000-0196-6107-c967-c5cfb1c2482a";
const characteristicUuid = "00000001-0196-6107-c967-c5cfb1c2482a";
const writeSize = 20; // Fits an ATT write at the minimum BLE MTU.

export class StudioBluetoothPort {
  #device;
  #characteristic;
  #reader;
  requestTimeout = 15000;

  static async request() {
    const device = await navigator.bluetooth.requestDevice({
      // Rokibo's current advertisements carry its name, but not the Studio UUID.
      // Firmware before the rename advertises "rokibo_rev2".
      filters: [{ services: [serviceUuid] }, { name: "rokibo" }, { name: "rokibo_rev2" }],
      optionalServices: [serviceUuid],
    });
    return new StudioBluetoothPort(device);
  }

  constructor(device) {
    this.#device = device;
  }

  async open() {
    try {
      this.#device.addEventListener("gattserverdisconnected", this.#onDisconnect);
      const server = await this.#device.gatt.connect();
      const service = await server.getPrimaryService(serviceUuid);
      this.#characteristic = await service.getCharacteristic(characteristicUuid);
      this.readable = new ReadableStream({
        start: (controller) => { this.#reader = controller; },
        cancel: () => { this.#reader = undefined; },
      });
      this.#characteristic.addEventListener("characteristicvaluechanged", this.#onValue);
      await this.#characteristic.startNotifications();
      this.writable = new WritableStream({
        write: async (bytes) => {
          for (let offset = 0; offset < bytes.length; offset += writeSize) {
            await this.#characteristic.writeValueWithResponse(bytes.subarray(offset, offset + writeSize));
          }
        },
      });
    } catch (error) {
      this.close();
      if (error.name === "NotFoundError") throw new Error("選んだ機器に ZMK Studio の Bluetooth サービスがありません。");
      throw error;
    }
  }

  #onValue = ({ target: { value } }) => {
    this.#reader?.enqueue(new Uint8Array(value.buffer, value.byteOffset, value.byteLength).slice());
  };

  #onDisconnect = () => this.close();

  close() {
    this.#device.removeEventListener("gattserverdisconnected", this.#onDisconnect);
    this.#characteristic?.removeEventListener("characteristicvaluechanged", this.#onValue);
    this.#reader?.close();
    this.#reader = undefined;
    if (this.#device.gatt.connected) this.#device.gatt.disconnect();
  }
}
