# Dependencies and attribution

This project was developed with generative AI assistance and user-directed design and testing. The snapshot contains source only; no third-party library source or compiled firmware is bundled.

- [Arduino ESP32 core](https://github.com/espressif/arduino-esp32): core license LGPL-2.1-or-later; individual component notices may differ.
- [NimBLE-Arduino](https://github.com/h2zero/NimBLE-Arduino): Apache-2.0.
- [ArduinoJson](https://github.com/bblanchon/ArduinoJson): MIT.
- [PubSubClient](https://github.com/knolleary/pubsubclient): MIT.
- [FreeRTOS kernel](https://github.com/FreeRTOS/FreeRTOS-Kernel): MIT.
- [DigiCert trusted roots](https://knowledge.digicert.com/general-information/digicert-trusted-root-authority-certificates): public certificate trust material included in trust.h, not a private key.
- ChatGPT Sites and Adafruit IO are hosted services subject to their own terms.

BLE protocol investigation drew on existing implementations for the controller family and local tests. Exact historical packet-source attribution and complete line-by-line provenance remain unresolved; no claim of exclusive rights to third-party material is made. The packet bytes document the observed device protocol. Refer to the upstream projects for their license terms and notices. Dependency versions and all transitive obligations have not been exhaustively audited.

No new open-source license is granted by this snapshot. Visibility permits inspection, not a blanket grant to reuse or redistribute the code. Any future licensing decision requires appropriate rights and provenance review.
