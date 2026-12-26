# Keychron M7 8K full-charge LED

Turns off the green LED at 100% over USB. Active charging (event 24) stays red.
Target: Keychron M7 8K, RTL8762G, USB `3434:D056`, bridge model `KCH8KM7`.

## Required firmware

Obtain the official **M7 8K 1.0.1** firmware from Keychron and extract the raw
`keychron_m7_8k_fw1.0.1.bin` into this directory. Firmware is not bundled.
The patcher requires exactly 187460 bytes with SHA-256
`22c0eb3b7e0f1b2b0daa6bf6e40ad589201587a6d8f120b0f819e605f54a555f`.
Version 1.0.0 has a different layout and is unsupported.

| File offset    | Before                | After            | Effect                                                                                                                         |
| -------------- | --------------------- | ---------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `0x21E07`      | `01`                  | `00`             | Event 23 in table `0x21CF0`: RGB `(0,1,0)` → `(0,0,0)`                                                                         |
| `0x28BB4`      | `01`                  | `00`             | `app_led` case `0x17`: `movs r0,#1` → `movs r0,#0`. Clears hardcoded green; timer extension `+8=2` remains.                    |
| `0x180..0x19F` | Original `image_hash` | New `image_hash` | SHA-256 from `0x1A0` through EOF, clearing `ctrl_flag.not_ready` (`0x80` at `0x1A4`) for hashing only. Already clear in 1.0.1. |

**Risk:** The original ECDSA signature at `0x000..0x046` is unchanged and does
not authenticate the modified image. This patch worked on a physical M7 8K,
but flashing unofficial firmware can brick the mouse. Keep the original file.
Do not disconnect USB, interrupt the update or let the computer sleep during flashing.

## Patch and check offline

Use Node.js and pnpm. Choose a new output filename; existing files are never overwritten.

```sh
pnpm install
node src/patch.mjs keychron_m7_8k_fw1.0.1.bin patched.bin
node src/flash.mjs patched.bin --check
```

Expected output (187460 bytes):

- File SHA-256: `47f573e84881b202613faf13943339f88b2daf949f6270f7d12c40e051d431a4`
- `image_hash`: `5165b3a424735b56a64c43c93af2930e598648c864a268db36a1af772717d5aa`
- Launcher CRC-32 (no final XOR): `0x143b351f`

## Flash over USB

Connect one M7 8K by USB cable. Close Keychron Launcher. Query the module
and DFU versions without starting an update:

```sh
node src/flash.mjs patched.bin --dry-run
```

Confirm the model is `KCH8KM7`. **Omitting the flag starts flashing immediately.**
The flasher accepts only the exact patched image above.

```sh
node src/flash.mjs patched.bin
```

After device verification, the mouse reboots. Allow up to 60 seconds for
version confirmation. The version stays `1.0.1`; check the LED at full charge
to confirm the change.
