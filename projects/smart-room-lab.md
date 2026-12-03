# Smart Room Lab

**Joshua Smith | Personal project | December 2026**

AI-assisted systems integration, IoT, product requirements, and iterative hardware testing.

## The problem

My existing LED lights required a remote or mobile app. I wanted conversational control, independent of my computer, using hardware I already owned and without adding a paid service.

## The solution

I combined an ESP32-C3, existing Bluetooth Low Energy lighting, a private ChatGPT integration and a managed IoT message broker. The microcontroller translates remote commands into Bluetooth lighting instructions and sends delivery status back through the broker. A later iteration added locally stored routines that interpolate color and brightness over time.

```mermaid
flowchart LR
  A[Conversational interface] --> B[Private MCP integration]
  B --> C[Managed IoT broker]
  C --> D[ESP32-C3]
  D --> E[Existing Bluetooth lighting]
  D -->|Status| C
  F[Calendar-aware scheduling] --> B
```

## Key decisions and experiments

| Challenge | Approach |
| --- | --- |
| Unnecessary custom device registration and provisioning complexity | I challenged the original approach and directed a pivot toward managed messaging, retaining working components. |
| Uncertain physical command delivery | I tested Bluetooth control locally before activating the remote system. |
| Inaccurate colors and missed rapid commands | I observed physical output, proposed timing changes and iterated on calibration. |
| Smooth wake-up lighting | I defined the desired sunrise behavior and tested an accelerated local preview. Stored keyframes let the device perform interpolation locally instead of relying on repeated cloud commands. |

## Results and limitations

- Eight initial local hardware control checks were reported successful, followed by a confirmed end-to-end physical response.
- The independently powered prototype reused equipment and existing service access, with no additional hardware purchases or paid services reported.
- Historical simulator: five unit tests passed during source recovery.
- Recovered backend: four substantive mocked test cases passed, and a local build succeeded.
- The routine-enabled source contains local scheduling, interpolation, cancellation and status reporting. Physical preview and override were tested during development; unattended nightly execution and sustained reliability were not established at publication.
- Manual color mismatches remain an open issue. Transmission acknowledgments are not proof of the actual visible output.

## My contribution

I originated the use case and constraints, configured and commissioned the hardware, supplied physical observations, directed design trade-offs, and tested the system. I proposed testing a much shorter animation interval and refined the intended color and wake-light behavior through experimentation.

AI assisted with research, software and firmware implementation, and troubleshooting. I distinguish conceptual ownership and hands-on execution from code-generation assistance; this is not a claim of independent embedded-software authorship.

## What I learned

A useful system is not necessarily the most technically elaborate one. Choosing a managed integration over a bespoke workflow reduced architectural complexity, while staged testing exposed the difference between successful message delivery and a successful physical outcome.

This project reinforced my interest in business systems, applied AI, and translating practical requirements into working solutions.

## Publication scope

This is a public project case study, not a deployable or open-source software release. The sanitized source and development evidence are preserved privately. The prototype is not production-hardened; no credentials, device identifiers, personal schedules, live endpoints, or executable firmware are published here.

[Return to my portfolio](../README.md)
