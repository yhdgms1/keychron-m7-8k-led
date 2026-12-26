import { readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { calculateImageHash, validateFirmwareImage } from "./firmware-image.mjs";

try {
  const { positionals } = parseArgs({ allowPositionals: true });

  if (positionals.length !== 2) {
    throw new Error("Usage: node src/patch.mjs <official.bin> <output.bin>");
  }

  const [input, output] = positionals;
  const bytes = readFileSync(input);

  validateFirmwareImage(bytes, true);

  bytes[0x21e07] = 0; // Event 23: clear the green channel.
  bytes[0x28bb4] = 0; // app_led: movs r0,#0; preserve the timer extension.
  calculateImageHash(bytes).copy(bytes, 0x180);

  validateFirmwareImage(bytes);

  writeFileSync(output, bytes, { flag: "wx" });
  console.log(`Created ${output}`);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
