<p align="center">
  <img src="docs/images/logo.png" alt="Linked Lamp" width="80">
</p>

<h1 align="center">Linked Lamp</h1>

<p align="center">
  An open-source Wi-Fi connected <strong>Friendship Lamp</strong>.<br>
  Tap your lamp to let someone know you're thinking of them — their lamp lights up in your chosen color, anywhere in the world. 
</p>

<p align="center">
  <a href="https://linkedlamp.com">Website</a> · <a href="https://linkedlamp.com/setup.html">Setup Guide</a> · <a href="https://linkedlamp.com/designs.html">Designs</a> · <a href="https://linkedlamp.com/faq.html">FAQ</a>
</p>

---

## ✨ Features

- **Touch Gestures** — Tap to send, double-tap to turn off, hold to pick a new color
- **Breathing Glow** — 20-second pulsing animation (sine wave, ~2s cycle) when a signal arrives, then steady light
- **Smooth Color Transitions** — 5-second gradual fade from current color to new color on every signal
- **Send Confirmation Flash** — Single tap briefly flashes your sent color for 1 second, then reverts
- **Color Pick Confirmation** — After hold-release color selection, lamp flashes the picked color for 3 seconds
- **Color Cycle Presets** — Send multi-color animated sequences from the web app with configurable hold and transition times
- **Virtual Bonfire Mode** — Share a synchronized, organic flickering campfire with your partner from the web app, stoked by adding logs
- **Co-Pomodoro** — Share a focus timer with sapphire lighting for work, gently pulsing peach for breaks, and a golden completion glow
- **Co-Breathe (beta)** — Follow a shared seafoam glow with four breathing presets, custom timing and optional spoken cues on each phone
- **Customizable** — Set your default color, lamp-on duration (1–30 min), and max brightness
- **Nighttime Mode** — Schedule quiet hours with timezone-aware NTP-based timing; reduce brightness or keep the lamp fully off
- **Web App** — Installable PWA with Light/Dark/System themes, QR code login, multi-group & supplementary lamp support, settings, and OTA update checks
- **Preset Signals** — Quick-send "I Love You", "I Miss You", or custom messages, optionally shared and synced with your partner
- **3D Enclosures & Tabletop AR** — 17 printable STEP designs with interactive 3D and 1:1 scale AR previews
- **[Parametric lamp designer](docs/designer.html)** — Shape a custom diffuser and base, add patterns and raised lettering, and export print files for either hardware version.
- **Lithophane Designer** — Use up to 7 photos or wrap a panorama around six walls. Edit locally in the browser and download the base STEP and custom STL in a ZIP.
- **Ambient Mode** — Optional low-power glow (10% of daytime brightness) in your chosen color or animated effect when the lamp is inactive
- **Living Sky** — Follow the clear sky over any city or coordinates, from peach sunrise through sky blue daylight and coral sunset to midnight blue
- **OTA Updates** — On-demand wireless firmware updates with HTTPS host validation and automatic rollback protection (firmware is only marked valid after MQTT connects)
- **Multi-Broker Support** — Works with EMQX, HiveMQ, Eclipse Mosquitto, and any TLS-capable MQTT broker
- **Resilient Connectivity** — Auto-reconnects WiFi and MQTT; reboots after 5 minutes of WiFi failure; retries MQTT every 5 seconds with escalating recovery strategies

## 🔧 Hardware Options

You'll need an **ESP32-WROOM** dev board, a **TTP223** touch sensor, and a 3D-printed enclosure. Then choose one of two lighting methods:

| | PCB | NeoPixel |
|---|---|---|
| **Light Source** | 6× Common Anode RGB LEDs on a custom PCB | WS2812B NeoPixel Ring (up to 16 LEDs, 66mm) |
| **Soldering** | Through-hole components onto PCB | 3 wires to the ESP32 |
| **Brightness** | Standard | Slightly brighter |

Both options produce nearly identical lamps. Any Linked Lamp can connect to any other Linked Lamp regardless of which method was used.

### Design a custom lamp

In **Lamp designs → Design your own lamp**, start with Helix for a 135° twist and 24 ribs. Adjust the profile, surface and text. In **Base**, shape the four side panels while the hardware mounts, USB-C and touch sensor stay fixed. Select the 100 mm PCB or 67 mm NeoPixel version and choose **Download ZIP**. All editing happens locally in your browser. Open the extracted `Design.json` to resume later.

The ZIP includes a diffuser STL, matching base, settings and printing instructions. Standard bases use the original M2.5 or Spokes STEP. Customized bases use STL. The fixed 4 mm hex socket matches the current Standard bases. Check the layer preview and test the fit on your printer before assembly.

GitHub Pages serves the designer directly from `docs/`. After the page loads, editing and downloads work offline in the open tab. The browser uses the committed JavaScript and model files. The Python scripts in `tools/` are for maintainers regenerating those files when the CAD changes. Publishing the existing designer requires no Python or backend service.

### Preview a lamp on your table

Open [Lamp designs](https://www.linkedlamp.com/designs.html), select a design and tap the **AR cube icon** below the reset arrow. On a computer, scan the QR code in the popup with your phone, then tap the same icon. The link carries the design, hardware, base color, light setting and base-only selection.

- **Android** — In Chrome on a compatible phone, slowly scan a well-lit table. Tap **Place lamp**, drag to move it and twist with two fingers to rotate it. Use **Reset placement** to scan again.
- **iPhone** — Safari opens Quick Look. Use its configuration menu to switch colors and light settings when available. For a custom color or a new placement, return to the preview, adjust the controls and tap the AR icon again.

The AR model uses the dimensions of the assembled STEP mesh at 1:1 scale. Tracking can drift, especially on glass or featureless surfaces. Use the listed measurements to check tight clearances. The 3D preview also works without camera access.

### Wiring

| Signal | GPIO |
|---|---|
| Touch Sensor (TTP223 IO) | 4 |
| **PCB** — Red / Green / Blue channels | 13 / 14 / 27 |
| **NeoPixel** — Data IN | 27 |

Schematics and PCB Gerber files are in `Circuit/`. 3D-printable enclosure files are in `3D Models/`.

## 🚀 Setup

### Browser-Based Setup (Recommended)

The [Setup Guide](https://linkedlamp.com/setup.html) walks you through the entire process:

1. **Parts** — Choose PCB or NeoPixel, download 3D files, and gather components
2. **Assembly** — Solder, wire, and assemble the lamp (takes less than 30 minutes)
3. **Software** — Flash firmware from your browser (Chrome/Edge) or via PlatformIO

### PlatformIO (Advanced)

For developers who want to modify the firmware or use a custom MQTT broker:

1. Install [VS Code](https://code.visualstudio.com/) + [PlatformIO](https://platformio.org/)
2. Open `firmware/pcb/` or `firmware/neopixel/` depending on your hardware
3. Copy `data/config.example.json` → `data/config.json` and fill in your details:
   ```json
   {
     "device_id": "A",
     "mqtt_server": "your-broker.someMQTTBroker.com",
     "mqtt_port": 8883,
     "mqtt_user": "your_username",
     "mqtt_pass": "your_password",
     "delimeter": "/",
     "ota_url": "https://www.linkedlamp.com",
     "owner_name": "Your Name"
   }
   ```
   Set `device_id` to `"A"` for the first lamp and `"B"` for the second. Use the same broker credentials for both.
4. **Upload Filesystem Image** (PlatformIO sidebar → esp32dev → Platform) to push config
5. **Upload** (→ arrow in the bottom bar) to flash firmware
6. Repeat for the second lamp with `device_id` set to `"B"`

### Turning off a signal in 1.0.7

Update your primary lamp and any secondary lamp to 1.0.7 or later. On the **Send** tab, tap the power icon in the top right below Appearance on mobile, or **Turn off my lamp** below the last received time on larger screens. With a second lamp, one tap stops the current color or cycle on both of your online lamps. Ambient lighting resumes if enabled and outside nighttime hours. The button leaves your partner's lamps and the last received time alone.

The app sends a single non-retained `OFF:A` or `OFF:B` on your side's `color_trigger` topic. Both lamps on that side share a device ID. They return to standby in RAM without writing to flash, updating the last received time, publishing settings, or touching the retained connections topic. During a shared session, use **Put out fire** or **End session**.

You can also remotely toggle the touch sensor on each of your online lamps (primary and secondary separately) from the status indicator popup in the top right. Confirming sends a non-retained `TOUCH:A`, `TOUCH:A2`, `TOUCH:B`, or `TOUCH:B2` on your side's `color_trigger` topic; the targeted lamp flips its touch sensor state and saves it to flash without updating the last received time or publishing extra state over MQTT.

### Living Sky in 1.0.6

Update your lamp and any supplementary lamp to 1.0.6 or later. In **Settings → Ambient mode**, turn on ambient lighting, tap the effect icon, then select **Living Sky**. Choose a city from the results or enter decimal latitude and longitude separated by a comma. Use negative values for south and west. The preview shows the current clear sky at that location. Tap **Save** to apply it.

The ESP32 uses its NTP clock and the selected coordinates to calculate solar elevation. After a cold boot it waits for a valid clock. Once configured, it works with the dashboard closed. Incoming signals and shared sessions take priority, and your lamp's own nighttime schedule still turns the glow off. The sky models clear conditions throughout the year, including polar day and night.

The location name and coordinates are saved on the lamp and in its existing retained MQTT settings. Anyone with access to those settings can read them. Choose a nearby city for approximate location. No GPS permission, API key, weather service or additional MQTT topic is needed.

City search loads a static index by initial only when you type. The index uses [GeoNames](https://www.geonames.org/) data under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), filtered, rounded and grouped for local search. To regenerate it, download `cities1000.zip`, `admin1CodesASCII.txt` and `countryInfo.txt` from the [GeoNames dump](https://download.geonames.org/export/dump/) into one folder, then run `python tools/build_sky_cities.py <folder>`. The solar model follows the [US Naval Observatory's solar coordinate equations](https://aa.usno.navy.mil/faq/sun_approx).

### Shared connections

Update both lamps, any supplementary lamps, and all copies of the web app together. End any active session before upgrading. Earlier firmware uses separate topics and cannot join a 1.0.5 session.

Both sides of a pair need read and write access to one retained MQTT topic, `linkedlamp/connections` or `<username>/f/ll_connections` for the underscore format. Once all devices are updated, the A and B bonfire and pomodoro feeds can be retired. Ordinary signals, settings and OTA updates keep their existing topics.

| Retained payload | Effect |
| --- | --- |
| `BONFIRE:<lastLogMs>` | Start the fire or add a log. The fire expires after an hour. |
| `POMO:<startMs>:<totalMin>:<workMin>:<breakMin>` | Start or resume the same timer on both lamps and every connected app. |
| `BREATHE:<startMs>:<rounds>:<in>:<full>:<out>:<empty>` | Follow complete breaths. Inhale and exhale last 2–15 seconds each. Each hold lasts 0–15 seconds. The session can last up to 30 minutes. |
| `OFF` or `OFF:NIGHT` | End the active session manually or for night mode. |

Timestamps are Unix milliseconds. Each new session replaces the previous one. Reconnecting clients calculate the current phase from the retained timestamp and ignore expired sessions. Recovery after power loss requires broker retention and a synchronized lamp clock.

Run `node --test tests/connections.test.cjs` to exercise both topic formats with simulated clients.

#### Co-Breathe in 1.0.8-beta.3

Update both primary lamps and all supplementary lamps, then refresh the app on each phone. Choose **Send → Connections → Co-Breathe**. The session length rounds to whole breaths. The light fades between 40% and 100% of the session brightness, with a steady bright hold after inhaling and a steady dim hold after exhaling.

Before starting, the app checks both primary lamps and any online supplementary lamps with `BCLK?` and `BCLK!` on the existing connections topic. It estimates each lamp's delivery delay from half the round trip. If any clock is unavailable or the adjusted readings differ by more than 250 ms, the app requests an NTP refresh (`BNTP`), waits 1.5 seconds and checks once more. Each check takes up to 1.5 seconds. If the clocks still disagree, the session starts using the phone's time.

The phone sends the current Unix time in milliseconds, a start time three seconds ahead, the last clock check and each lamp's estimated delay in a live `BTIME` message. A lamp with a missing or inaccurate clock uses the time elapsed since it answered that check, or the phone's send time if it missed the check. This only affects the breathing session. Each lamp keeps its own system clock and Night Mode schedule.

Only the `BREATHE` session is retained. All lamps and phones calculate the phases from the same start time across time zones. A phone joining mid-session can check lamp A's session clock independently.

Each person can enable **Voice guidance** locally. Keep the app visible for audio. The three short clips in `docs/my/audio/` were generated locally with Kokoro-82M v1.0 (`af_nicole`) and trimmed to fit the shortest phases. The app schedules those files with Web Audio. No voice service runs during a session.

Run `node --test tools/breathe.test.cjs` for the PWA and compile `tools/breathe_test.cpp` with a C++11 compiler to check the firmware timing.

### Preset sync

The web app uses two retained preset topics per pair, `linkedlamp/A/presets` and `linkedlamp/B/presets` (or `<username>/f/ll_A_presets` and `<username>/f/ll_B_presets`). Each side writes its own topic and reads both. Each document contains that side's personal signals, display order, and shared revisions, including removals. Personal signals appear only in the owner's list, but anyone with read access to the topic can inspect the payload.

Refresh all copies of the web app before editing presets. During migration the app temporarily reads the old `shared_presets` topics one at a time to recover prior edits and deletions. Keep those topics available until both sides have verified their lists. The app never publishes to the old topics or deletes broker data. No lamp firmware change is needed for preset sync.

Run `node --test tests/presets.test.cjs` to check migration, sharing, ordering and concurrent edits.

### First Boot

On first power-up, the lamp creates a Wi-Fi network called **"Linked Lamp Setup"**. Connect from your phone, select your home network, and enter the password. The lamp will remember it across restarts.

### Web App

The Setup Guide generates personalized Web App UIDs for each lamp. Each person gets a unique token that connects them to the right lamp. You may also choose to save the website as a progressive web app (PWA) on your phone for easier access.
```
https://www.linkedlamp.com/my
```

After the first visit, credentials are saved — you can just open the page normally.

## 📱 How to Use

| Action | What Happens |
|---|---|
| **Single Tap** | Sends your default color to the other lamp. Flashes the sent color for 1 second as confirmation. |
| **Double Tap** | Turns off your lamp or ends the shared Bonfire or Co-Pomodoro session for both lamps. |
| **5+ Taps** | Resets WiFi settings (only works when lamp is off). Flashes red before restarting. |
| **Hold 1.5s+** | Cycles through all colors (~6 seconds per full rotation). Lift your finger to pick — the lamp flashes your selection for 3 seconds, then saves it as your new default. |

## 🔄 Pushing OTA Firmware Updates (For Maintainers)

1. Compile in PlatformIO — binary outputs to `firmware/[type]/.pio/build/esp32dev/firmware.bin`
2. Run `python docs/flash/build_template.py` to copy binaries
3. Commit and push to GitHub — GitHub Pages hosts the update files
4. Users can trigger an update on-demand by tapping "Check for Update" in the web app.

The ESP32 automatically rolls back if new firmware crashes before reaching `setup()`.

## 📜 License

GNU General Public License v3.0 — see [LICENSE](https://www.gnu.org/licenses/gpl-3.0.html).

## 🙏 Credits

[WiFiManager](https://github.com/tzapu/WiFiManager) · [PubSubClient](https://github.com/knolleary/pubsubclient) · [ArduinoJson](https://github.com/bblanchon/ArduinoJson) · [NTPClient](https://github.com/arduino-libraries/NTPClient) · [Adafruit NeoPixel](https://github.com/adafruit/Adafruit_NeoPixel) · [iro.js](https://iro.js.org/) · [MQTT.js](https://github.com/mqttjs/MQTT.js) · [esptool-js](https://github.com/espressif/esptool-js) · [html5-qrcode](https://github.com/mebjas/html5-qrcode) · [pdf-lib](https://pdf-lib.js.org/) · [qrcode-generator](https://github.com/kazuhikoarase/qrcode-generator)
