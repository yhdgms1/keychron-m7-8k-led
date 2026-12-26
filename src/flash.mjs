import { readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { BridgeDfuDevice } from "./bridge.mjs";
import { validateFirmwareImage } from "./firmware-image.mjs";

try {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      check: { type: "boolean" },
      "dry-run": { type: "boolean" },
    },
  });

  if (positionals.length !== 1 || (values.check && values["dry-run"])) {
    throw new Error("Usage: node src/flash.mjs <patched.bin> [--check | --dry-run]");
  }

  const bytes = readFileSync(positionals[0]);
  const crc = validateFirmwareImage(bytes);

  if (!values.check) {
    const bridge = new BridgeDfuDevice();

    try {
      await bridge.readVersions();

      if (!values["dry-run"]) {
        await bridge.transfer(bytes, crc);
      }
    } finally {
      bridge.close();
    }

    if (!values["dry-run"]) {
      console.log("Waiting for reboot...");

      const deadline = Date.now() + 60000;
      let lastError;
      let rebooted = false;

      while (Date.now() < deadline && !rebooted) {
        await sleep(500);

        try {
          const reopened = new BridgeDfuDevice();

          try {
            const version = await reopened.readVersions();

            if (version !== "1.0.1") {
              throw new Error(`Unexpected firmware: ${version}`);
            }

            rebooted = true;
          } finally {
            reopened.close();
          }
        } catch (error) {
          lastError = error;
        }
      }

      if (!rebooted) {
        throw new Error(`Reboot unconfirmed: ${lastError?.message}`);
      }
    }
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
