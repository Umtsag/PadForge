# PadForge

English | [Türkçe](README.tr.md)

Desktop utility for Windows 10/11 that routes XInput and DirectInput gamepads to virtual Xbox 360 controllers.

Built mainly to work around stuck or faulty triggers and buttons by ignoring broken inputs and remapping them to other buttons or 2-button combos, tuning analog stick deadzones and response curves, and binding macros to controller inputs.

## What it does

- Manages up to 4 physical controllers at the same time.
- Runs an idle baseline scan to detect stuck buttons, triggers pinned at 255, and drifting analog axes.
- Walks through a step-by-step setup wizard to map buttons and stick directions.
- Supports single-button, 2-button combo (e.g. `L3 + LB -> LT`), and axis bindings, with optional source-button suppression.
- Shows live test telemetry with a 2D analog stick radar, trigger gauges, raw vs. virtual output comparison, and per-axis deadzone, sensitivity, and curve controls.
- Supports 5 macro types: combo remap, timed button sequences (with live recording), turbo, toggle-hold, and keyboard/mouse actions via SendInput.
- Outputs to virtual Xbox 360 slots through ViGEmBus and hides the physical controller via HidHide to prevent double input in games.
- Optionally starts with Windows and minimizes to the system tray when closed.

## Requirements

- Windows 10 or Windows 11 (64-bit)
- [ViGEmBus](https://github.com/nefarius/ViGEmBus/releases) (virtual Xbox 360 bus driver)
- [HidHide](https://github.com/nefarius/HidHide/releases) (recommended to prevent double input)
- Microsoft Edge WebView2 Runtime (preinstalled on Windows 11)

## Installation

### Prebuilt installer

Download and run `PadForge_0.1.0_x64-setup.exe` from the Releases page.

To check and install missing drivers in one step, run `installer/PadForge_Kurulum.bat`. The script detects and installs missing ViGEmBus, HidHide, and WebView2 components automatically.

To run specific steps from PowerShell:

```powershell
# Check system and driver status only
powershell -ExecutionPolicy Bypass -File .\installer\PadForge_Kurulum.ps1 -CheckOnly

# Install missing drivers without installing the app
powershell -ExecutionPolicy Bypass -File .\installer\PadForge_Kurulum.ps1 -SkipAppInstall
```

### Build from source

Requires Node.js 20+ and Rust (stable).

```powershell
npm install
npm run tauri dev
```

For a release build and NSIS installer:

```powershell
npm run tauri build
```

To preview the UI in a browser with mock controller data (no hardware or Tauri required):

```powershell
npm run dev
```

## Project layout

- `src/` — React + TypeScript + Tailwind UI, live telemetry views, and interactive controller diagram
- `src-tauri/src/` — Rust backend (XInput/DirectInput polling, remapping, macro engine, calibration, ViGEmBus, HidHide, SendInput)
- `installer/` — Windows driver check and setup scripts (`PadForge_Kurulum.bat`, `PadForge_Kurulum.ps1`)

## Notes

- A reboot may be required after installing HidHide for the first time before device hiding takes effect.
- Installing drivers or changing HidHide cloaking rules may require administrator privileges.
- Profiles are saved to `%APPDATA%\PadForge\profiles.json`.

## License

Licensed under the MIT License. See [LICENSE](LICENSE) for details.
