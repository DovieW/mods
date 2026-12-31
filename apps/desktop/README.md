Desktop Mods
============

Run the installed mods command to open Desktop Mods. Use mods doctor --json to check local integrations.

### Shared providers

Choose Desktop Mods in a connected app to use compatible accounts. Standard installations of Kol, transcribe and ImageGen can update without renewed approval. Requests may incur charges. Disable AI Providers to stop shared inference.

### Browser Assistant

Browser Mods can ask Desktop Mods to wait for, hover over, scroll to or click one control on an authorized foreground Chrome tab. The native host starts the bundled Playwright Core transport for one operation. It talks to the extension over the existing native messaging channel. It never launches a second browser, opens a debugging port or requests provider credentials. Switching tabs or navigating interrupts the operation. Regular page actions still work without Desktop Mods.

### Instant Menu on Kubuntu

Open Instant Menu from the catalog or the existing Instant Connect launcher.
Use a fixed shortcut for one-click connection, or open Connections for all
saved networks, paired devices and auto-close. Displays, Audio and Quick
actions open separate pages. Back, Escape or Backspace returns home.
After the first launch, the menu stays loaded in the background for this login.
Reopening returns home and refreshes saved connections and the focused window.
Switching apps dismisses the menu. Use the pin beside Refresh to keep it
above other windows on all workspaces, even after a successful connection.
Closing the menu resets the pin. Refresh rescans devices. Brightness uses individual PowerDevil
outputs. Hardware key mappings remain in system provisioning.

For one laptop panel and one external screen, choose a mode and confirm within
15 seconds. Extend recalls the last confirmed direction per monitor. Restore
uses the preceding layout. More complex setups open KDE Display Configuration.
Move window moves the previously focused window between extended screens.
Keep secondary displays on all workspaces enables the KDE script that keeps
windows visible across virtual desktops on secondary screens.
Choose Resolution on any active screen to see its supported sizes. Scaling
stays unchanged. The closest available refresh rate is selected automatically.
Changes revert after 15 seconds unless confirmed.

Start presentation extends above, then after confirmation uses the front
external window, a three-hour notification inhibitor, a power inhibitor and
CopyQ's temporary history. End presentation releases those overrides and
restores prior desktop membership and unchanged layout. Reopen the menu after
interruption and use End presentation to finish cleanup. Independent timers
remain separate. The existing session integrations require KDE Plasma 6,
KScreen with native mirroring, system PyQt6, dbus-python and PyGObject.
Audio uses pactl. Optional commands may be missing on other Linux systems.

### Screenshot feedback on KDE

Select a screenshot action in search to run it. Select **Screenshot Tools**
for settings. Fast captures draw feedback on the original display, window
or selected rectangle. Edge glow draws directly on Wayland after clipboard
publication. Browser Mods 0.33.1 and later can draw in the source page or
crop selection via the optional desktop connection. Protected pages and
hidden tabs may suppress visual feedback.

Open **Desktop Mods → Screenshot Tools → Screenshot feedback**. None is
selected initially. Sound and Notification start off for each style, including
None. Try Preview without capturing anything. All styles share one tone,
volume and notification message. Leave the message blank for the actual
result or include `{result}` anywhere in your own message. Do Not Disturb
silences automatic sounds and notifications.

| Visual | Options |
| --- | --- |
| None | Optional sound and notification only |
| Edge glow | Edges, color, width and duration |
| Checkmark | Corner, color, size and duration |
| Label | Corner, color, text size, detail and duration |
| Flash | Color, intensity and duration |

Reduce motion disables fading and replaces the flash with a steady edge.
Each profile saves local settings in `~/.config/mods/screenshot-feedback.json`.
Browser Mods can report a successful action through its optional desktop
connection. Only a fixed result name travels over that connection.

**Use fast KWin capture** registers the installed `mods-kde-capture` executable
for KDE ScreenShot2 in the user's applications directory. It captures only on
request. Only the helper needs the KDE grant. No image is stored for feedback.
Turn this off to remove the entry and use the KDE portal, Spectacle and
Flameshot again. The fast path uses Wayland, Qt 6 and libpng. The visual cues
use system PyQt6 QtQuick and KDE LayerShellQt. Tones use PipeWire.

Print uses the target chosen in Instant Menu. Alt+Print and Meta+Print copy
the active window. Meta+Shift+S copies a rectangle. Release the mouse to copy,
or press Escape or right-click to cancel. Meta+Ctrl+Shift+S opens the editor
instead. Meta+Shift+T extracts text and Meta+Shift+L opens Ask. These two
actions retain the existing AI provider controls. Plain image capture stays
local. Selecting a region for editing or Ask leaves the clipboard untouched.

### Obsidian

The optional Obsidian Mods command uses Node.js 24 or later and a separate
bundle at `~/.local/lib/obsidian-mods/cli.cjs`. Use `mods obsidian --help`
for supported commands and `mods obsidian doctor --vault PATH --json` to
check a vault. This command runs on demand and starts no background services.

## Link Routing

Open **All Mods → Link Routing** or run `mods settings link-routing`. Choose
a local Chrome profile and click **Use this profile**. **Test link** opens
example.com through the OS, so check the Chrome profile picture. Routing
starts off. No extension or background URL watcher is needed.

- On Kubuntu with Plasma 6, Desktop Mods installs a user launcher and
  remembers the previous HTTP, HTTPS and Plasma browser choices. **Restore
  defaults** restores entries still managed by Desktop Mods.
- On Windows, select **Desktop Mods Link Routing** for both HTTP and HTTPS
  in Default apps. To restore, select your previous browser for those
  protocols and click **Restore defaults** to remove the registration.
- Apps that explicitly open a browser and links within Chrome keep their
  own behavior. Restore defaults before removing Chrome or the chosen
  profile. Profile names and directory identifiers stay local.

Use `mods links status --json` to see the local profile directory IDs.
For example, `mods links use "Profile 1"`, `mods links test` and
`mods links restore` perform the corresponding actions.

## Window Drag

Open **All Mods → Window Drag** or run `mods settings window-drag`. Choose
**Alt** or **Meta / Windows** and select **Use selected key**. Hold that key
and drag inside a window. The left button moves it. The right button resizes
it from the side or corner near the pointer. Release the button to finish.

On KDE Plasma 6 these gestures normally work with Meta already. Changing the
modifier also changes the key used with KDE's middle button and wheel actions.
**Restore KDE settings** keeps changes you made separately. KDE continues
handling the gestures after Desktop Mods closes.

On Windows the gestures start off and run only while Desktop Mods is in the
tray. Use normal, non-elevated windows. Maximized windows and the taskbar
are excluded. Fixed windows can move but cannot resize. Disable competing
mouse gestures in other tools first. **Turn off** stops the mouse listener.

Use `mods drag status --json`, `mods drag use alt`, `mods drag use meta`
or `mods drag restore`. Installing or upgrading leaves existing gestures alone.
