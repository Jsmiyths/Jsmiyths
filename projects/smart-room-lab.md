# Smart Room Lab

**Personal project · December 2026**

[View the firmware, backend source, calibration notes and tests](smart-room-lab/README.md). The source snapshot is sanitized for review; it is not a live deployment.

I wanted to control the LED lights in my room directly through ChatGPT, using hardware I already had. What started as a simple lighting project grew into a system that can also run a gradual sunrise routine based on my calendar.

## How it works

I used a spare ESP32-C3 to connect my existing Bluetooth LED controller to ChatGPT through a custom MCP integration and Adafruit IO. The ESP32 runs independently of my computer and communicates with the lights over Bluetooth.

```mermaid
flowchart LR
  A[ChatGPT] -->|MCP| B[Private integration]
  B --> C[Adafruit IO]
  C --> D[ESP32-C3]
  D -->|Bluetooth| E[LED lights]
  D -->|Status| C
  F[Calendar-based scheduling] --> B
```

The system supports power, color and brightness control. It also stores sunrise routines on the ESP32, allowing the device to handle gradual transitions locally instead of receiving a new cloud command for every lighting change.

## Building and testing it

The first approach involved a custom device registration and command queue. After encountering problems with that design, I challenged whether the extra infrastructure was necessary. Switching to a managed IoT broker simplified the system while preserving the components that already worked.

I tested the Bluetooth connection separately before integrating the remote controls. Once the system was connected, I experimented with command timing, color calibration and smoother brightness transitions. I shortened the animation interval and tested an accelerated sunrise preview.

## Results

- Working conversational control of my existing lights using a separately powered ESP32.
- No additional hardware purchases or paid services.
- All eight initial local lighting-control tests passed, along with the edge cases tested.
- Five simulator tests and four backend test cases passed; the backend also built successfully.
- Local sunrise previews and manual override demonstrated. Automatic calendar-based scheduling is configured, and an unattended routine test was successful.

The manual color mismatch issue was resolved during testing. This is a working personal prototype, not a finished commercial product.

## What I took away

I designed the project around a practical need, made the architectural decisions, set up and tested the hardware, and iterated on the results. I used AI to assist with research, code development and troubleshooting.

The most useful lesson was that a simpler architecture can be more valuable than a more elaborate one. Working through the project also reinforced how important it is to test what a system actually does, rather than rely on a successful software response.

[Back to my portfolio](../README.md)
