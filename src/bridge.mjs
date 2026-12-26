import HID from "node-hid";
import { Observable, Subject, TimeoutError, firstValueFrom, of, retry, timeout } from "rxjs";

/**
 * Build a 32-byte bridge frame with the AA header.
 *
 * @param {...number} fields Bytes following the AA header.
 * @returns {Buffer}
 */
const packet = (...fields) => {
  const frame = Buffer.alloc(32);
  frame.set([0xaa, ...fields]);

  return frame;
};

/**
 * Build a WRITE_CHUNK (100) frame.
 *
 * @param {Uint8Array} chunk Up to 16 data bytes.
 * @param {number} sequence Frame sequence number (4..255, then 1..255).
 * @param {number} upgradeDfuVersion 0 for data at byte 6, 1 for byte 8.
 * @returns {Buffer}
 */
const buildChunkPacket = (chunk, sequence, upgradeDfuVersion) => {
  const length = chunk.length + 3;
  const frame = packet(0x56, length, ~length, sequence, 100);
  let offset = 6;

  if (upgradeDfuVersion === 1) {
    frame[7] = sequence;
    offset = 8;
  }

  frame.set(chunk, offset);
  // The bridge sums only the command and data, excluding both copies of seq.
  const checksum = chunk.reduce((sum, byte) => sum + byte, 100);
  frame.writeUInt16LE(checksum & 0xffff, offset + chunk.length);

  return frame;
};

/**
 * Build a VERIFY_CRC32 (101) frame.
 *
 * @param {number} crc Launcher CRC-32 of the whole image (no final XOR).
 * @returns {Buffer}
 */
const buildVerifyPacket = (crc) => {
  const frame = packet(0x55, 11, 0xf4, 1, 101);
  frame.writeUInt32LE(crc, 6);
  frame.writeUInt32LE(crc, 10);

  const checksum = frame.subarray(5, 14).reduce((a, b) => a + b);
  frame.writeUInt16LE(checksum, 14);

  return frame;
};

/** USB bridge DFU for a single connected Keychron M7 8K. */
class BridgeDfuDevice {
  /** @type {number|undefined} */
  upgradeDfuVersion;

  /** Open and validate the single M7 8K bridge collection. */
  constructor() {
    const matches = HID.devices(0x3434, 0xd056).filter((d) => d.usagePage === 0x8c && d.usage === 1);

    if (matches.length !== 1) {
      throw new Error("Connect exactly one M7 8K via USB");
    }

    /** @type {Subject<Buffer>} */
    this.reports = new Subject();
    /** @type {import("node-hid").HID} */
    this.device = new HID.HID(matches[0].path);
    this.upgradeDfuVersion = undefined;

    this.device.on("error", (error) => this.reports.error(error));
    this.device.on("data", (buf) => {
      if (buf[0] === 0xb1) {
        this.reports.next(buf.subarray(1));
      }
    });
  }

  /** Close the HID handle. */
  close = () => {
    this.device.close();
  };

  /**
   * Send a request and wait for the matching response frame.
   *
   * @param {Uint8Array} frame Request frame.
   * @param {number} [ms=1500] Timeout per attempt.
   * @param {number} [retries=0] Retries after a timeout.
   * @returns {Promise<Buffer>}
   */
  request = (frame, ms = 1500, retries = 0) => {
    const response = new Observable((subscriber) => {
      const received = [];
      let expected;

      subscriber.add(
        this.reports.subscribe({
          error: (error) => subscriber.error(error),
          next: (report) => {
            const header = report[0] === 0xaa && report[1] === 0x55;

            if (!received.length) {
              if (!header || report.length < 9 || report[6] !== frame[4] || report[7] !== frame[5]) {
                return;
              }

              if (report[8] === 255) {
                return subscriber.error(new Error(`Command ${frame[5]} rejected`));
              }

              // Only GET_MODULE_VERSION spans multiple input reports.
              expected = frame[5] === 96 ? report[2] + 5 : report.length;
            } else if (header || report[0] === 0xe2 || report[0] === 0xbc) {
              return;
            }

            received.push(...report.subarray(0, expected - received.length));

            if (received.length === expected) {
              subscriber.next(Buffer.from(received));
            }
          },
        }),
      );

      if (!subscriber.closed) {
        this.device.write([0xb2, ...frame]);
      }
    });

    return firstValueFrom(
      response.pipe(
        timeout(ms),
        retry({
          count: retries,
          delay: (error) => {
            if (!(error instanceof TimeoutError)) {
              throw error;
            }

            return of(null);
          },
        }),
      ),
    );
  };

  /**
   * Query model, firmware, hardware and DFU versions.
   *
   * @returns {Promise<string>} Firmware version.
   */
  readVersions = async () => {
    const payload = (await this.request(packet(0x55, 3, 0xfc, 1, 96, 96))).subarray(5);

    if (payload.length < 36) {
      throw new Error("Short module version response");
    }

    const ascii = (start) => String.fromCharCode(...payload.subarray(start, start + 10).filter((b) => b !== 0));
    const model = ascii(4);

    if (model !== "KCH8KM7") {
      throw new Error(`Unexpected model: ${model}`);
    }

    const response = await this.request(packet(0x55, 3, 0xfc, 2, 97, 97));

    if (response.length < 11 || ![1, 2].includes(response[9])) {
      throw new Error("Invalid DFU version");
    }

    this.upgradeDfuVersion = response[10];

    console.log(`${model} fw=${ascii(16)} hw=${ascii(26)} DFU=${response[9]} upgrade=${response[10]}`);

    return ascii(16);
  };

  /**
   * Write and verify the image, then activate it.
   *
   * @param {Uint8Array} bytes Firmware image.
   * @param {number} crc Launcher CRC-32 of the whole image.
   * @returns {Promise<void>}
   */
  transfer = async (bytes, crc) => {
    const version = this.upgradeDfuVersion;

    await this.request(packet(0x55, 4, 0xfb, 2, 98, 0, 98));
    await this.request(packet(0x56, 4, 0xfb, 3, 99, version, 99 + version));

    let sequence = 4;

    for (let offset = 0; offset < bytes.length; offset += 16) {
      const chunk = bytes.subarray(offset, offset + 16);
      const ack = await this.request(buildChunkPacket(chunk, sequence, version), 200, 5);

      if (ack[8] !== 0) {
        throw new Error(`Write failed at ${offset}: status ${ack[8]}`);
      }

      sequence = sequence === 255 ? 1 : sequence + 1;

      if (offset % 16000 === 0) {
        console.log(`Writing ${offset / 16 + 1}/${Math.ceil(bytes.length / 16)}`);
      }
    }

    // Only zero permits activation. Missing or unknown status bits must fail closed.
    const status = (await this.request(buildVerifyPacket(crc), 5000))[9];

    if (status !== 0) {
      const reasons = [status & 1 && "CRC-32", status & 2 && "SHA-256", status & 128 && "KCFWID"];

      throw new Error(`Verification failed (${status}): ${reasons.filter(Boolean).join(", ")}. Switch cancelled.`);
    }

    this.device.write([0xb2, ...packet(0x55, 3, 0xfc, 1, 102, 102)]);
  };
}

export { BridgeDfuDevice };
