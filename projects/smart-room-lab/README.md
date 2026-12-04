# Smart Room Lab — source snapshot

[Project case study](../smart-room-lab.md) · December 2026

A personal, AI-assisted ESP32-C3 lighting prototype. ChatGPT communicates through a private MCP backend; the backend uses Adafruit IO's HTTPS API, and the ESP32 receives commands over MQTT/TLS and controls an existing ELK-BLEDDM lighting controller over Bluetooth Low Energy.

This is a curated source snapshot for technical and academic review, not a live control endpoint, a complete deployment export, or a production-ready smart-home platform. Personal configuration values are placeholders. The private development history, credentials, device addresses, live hosting identifiers, personal schedules and raw transcripts are not included.

## Contents

- [ESP32 firmware](firmware/SmartRoom/SmartRoom.ino): manual RGB/power/brightness control, stored routines, local interpolation, expiry, duplicate handling, status and serial preview.
- [MCP backend](backend/worker/index.js): input validation, persistent desired state, five tools, color calibration and routine handling.
- [Adafruit IO bridge](backend/worker/adafruit.js): authenticated HTTPS requests, expiring commands and acknowledgment matching.
- [Automated tests](backend/worker/index.test.js): mocked upstream requests and local SQLite; no live hardware needed.
- [Calibration and testing notes](CALIBRATION.md).
- [Dependencies and attribution](THIRD_PARTY_NOTICES.md).

## Reviewing or testing locally

The archived backend was tested with Node 22.16.0. From this folder, run:

```sh
cd backend
npm test
npm run build
```

The tests use Node's experimental SQLite API and mocked network requests. The build generates a platform-specific bundle. The device-table migration is retained solely for compatibility with the original migration sequence and test harness; the current design uses the managed IoT broker rather than a custom queue.

Firmware: ESP32-C3 Dev Module, Arduino ESP32 core 4.0.0, NimBLE-Arduino 2.6.0, ArduinoJson 7.x and PubSubClient. The exact complete installed dependency set has not been verified. The original build used a larger application partition after the default partition proved too small. Copy `firmware/SmartRoom/secrets.h.example` to `secrets.h` locally if configuring your own authorized hardware. Replace placeholders for the Wi-Fi network, password, broker key, broker username/topics, MQTT client ID and target BLE address with your own configuration. Never commit populated secrets or distribute compiled firmware containing credentials. Verify current server trust material against the official CA and provider before connecting.

Backend configuration: the broker account in `worker/adafruit.js` is a placeholder; `AIO_KEY` is a secret, `PHYSICAL_LIGHTS` defaults to false, and `DB` is a platform-managed D1 binding. The example hosting project ID is deliberately invalid. Do not deploy this snapshot unchanged.

## Security and validation boundary

The backend assumes a trusted hosting gateway supplies the authenticated-user header and restricts the site to the owner. The worker alone is not an authentication boundary: do not expose it directly to untrusted clients, enable shared-user access, or use real broker credentials without enforcing an independently verified owner-only ingress. Use private feeds, TLS certificate validation and a separate broker account as appropriate. Keep physical mode disabled during commissioning. The public code does not include access to the owner's device.

A BLE write acknowledgment is not independent confirmation of physical illumination. A scheduled routine can run locally without internet if power and a valid clock remain available; offline cold boot, sustained reliability and exact flashed binary equivalence have not been established. The 50 ms frame setting coexists with a 100 ms worker delay and packet delays, so actual frame cadence is not measured. Use a backup alarm for time-critical wake-up routines.

The December 2 recovery record reports four substantive backend tests and the helper entry passing, and a successful build. This publication is not a new firmware compile, live deployment, security certification or physical retest.

## Contributions

The project owner established the vision, requirements, scope, architecture decisions, hardware setup, experimental design, physical observations and validation; AI assisted with research, software implementation and troubleshooting. See the case study for the development narrative. No claim of sole manual code authorship or commercial readiness is made.
