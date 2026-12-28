# Joy-Con 2 — Web Bluetooth Input Inspector

A zero-dependency browser demo that connects to Nintendo Switch 2 **Joy-Con 2 (L)** and **Joy-Con 2 (R)** controllers over the [Web Bluetooth API](https://developer.mozilla.org/en-US/docs/Web/API/Web_Bluetooth_API) and visualizes live input state.

## Features
- Interactive SVG silhouettes for both **Joy-Con 2 (L)** and **Joy-Con 2 (R)** (all face, D-pad, shoulder, trigger, rail `SL`/`SR`, stick click, `Capture`, `Home`, and `C` buttons)
- 12-bit analog stick XY plot with one-click recentering
- Optical mouse sensor tracking pad with trail, deltas, and surface lift-off detection
- 6-axis IMU (accelerometer + gyroscope) bars and 3D tilt preview
- Player LED toggles and chime/sound test command
- Collapsible color-coded raw 63-byte input report hex inspector
- Built-in **Simulate Input** mode for testing without hardware

## Usage
Requires **Google Chrome** or **Microsoft Edge** over `https://` (e.g., GitHub Pages) or `http://localhost`:

```bash
python -m http.server 8765
```

1. Hold the small **Sync** button on the Joy-Con 2 rail until the LEDs flash (do not pair it in OS Bluetooth Settings first).
2. Open the page and click **Connect L** or **Connect R**.
3. Pick the controller in Chrome's Bluetooth dialog and click **Pair**.

## Protocol References
- [`mascii/joy-con-2-web-bluetooth-api-demo`](https://github.com/mascii/joy-con-2-web-bluetooth-api-demo)
- [`TheFrano/joycon2cpp`](https://github.com/TheFrano/joycon2cpp)
