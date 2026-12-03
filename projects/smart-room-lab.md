# Smart Room Lab

**Personal project · December 2026**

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

I tested Bluetooth control before connecting it to ChatGPT. Once the system was working, I experimented with how quickly the controller could process commands, adjusted colors based on their actual appearance, and explored how to make lighting transitions smoother.

Instead of sending individual commands from the cloud throughout a sunrise, the system now sends a single routine to the ESP32. I tested accelerated sunrise routines and experimented with shorter intervals between animation frames.

## Results

I can control the power, color and brightness of my existing lights through ChatGPT, without leaving my computer running. The project uses hardware and services I already had access to, with no additional purchases or subscription costs.

I also configured a nightly automation that uses an explicit wake-up event in my Google Calendar to schedule a ten-minute sunrise. The routine starts 15 minutes before I wake up and reaches full brightness five minutes before that time. Once stored, the ESP32 handles the lighting transitions locally, provided it has power and a valid clock.

Initial Bluetooth control tests, accelerated sunrise previews and manual override worked during testing. The recovered software also passed local simulator and backend tests. I'm still refining occasional color inconsistencies, and the first unattended nightly run has yet to be verified.

## What I took away

I designed the project around a practical need, made the architectural decisions, set up and tested the hardware, and iterated on the results. I used AI to assist with research, code development and troubleshooting.

The most useful lesson was that a simpler architecture can be more valuable than a more elaborate one. Working through the project also reinforced how important it is to test what a system actually does, rather than rely on a successful software response.

[Back to my portfolio](../README.md)
