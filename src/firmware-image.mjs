import { createHash } from "node:crypto";

const official = "22c0eb3b7e0f1b2b0daa6bf6e40ad589201587a6d8f120b0f819e605f54a555f";
const patched = "47f573e84881b202613faf13943339f88b2daf949f6270f7d12c40e051d431a4";

/**
 * Hash `file[0x1A0..EOF)` with `ctrl_flag.not_ready` cleared only in the hash input.
 *
 * @param {Uint8Array} bytes Firmware image.
 * @returns {Buffer} SHA-256 digest.
 */
const calculateImageHash = (bytes) => {
  const input = Buffer.from(bytes.subarray(0x1a0));
  input[4] &= 0x7f;

  return createHash("sha256").update(input).digest();
};

/**
 * Require the exact official input or patched output and return the launcher CRC.
 *
 * @param {Uint8Array} bytes Firmware image.
 * @param {boolean} [requireOfficial=false] Expect the unmodified official image.
 * @returns {number} Launcher CRC-32 of the whole file.
 */
const validateFirmwareImage = (bytes, requireOfficial = false) => {
  const digest = createHash("sha256").update(bytes).digest("hex");

  if (bytes.length !== 187460 || digest !== (requireOfficial ? official : patched)) {
    throw new Error(`Expected ${requireOfficial ? "official" : "patched"} M7 8K 1.0.1; got SHA-256 ${digest}`);
  }

  const hash = calculateImageHash(bytes);

  if (!hash.equals(bytes.subarray(0x180, 0x1a0))) {
    throw new Error("Invalid image_hash");
  }

  // Launcher CRC-32 covers the entire file without a final XOR.
  let crc = 0xffffffff;

  for (const byte of bytes) {
    let value = (crc ^ byte) & 0xff;

    for (let bit = 0; bit < 8; bit++) {
      value = value & 1 ? (value >>> 1) ^ 0xedb88320 : value >>> 1;
    }

    crc = (crc >>> 8) ^ value;
  }

  crc >>>= 0;

  console.log(`${bytes.length} bytes, SHA-256 ${digest}\nimage_hash ${hash.toString("hex")}, CRC-32 0x${crc.toString(16)}`);

  return crc;
};

export { calculateImageHash, validateFirmwareImage };
