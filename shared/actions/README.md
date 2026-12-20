# Mods actions SDK

An action is one operation that an installed mod owns. A routine arranges actions on **one device in one app**.
Keyboard shortcuts, the command palette, Quick Actions and NFC tags can all point at routines.
A tag on a headphone case can run [Connect my earbuds](examples/connect-earbuds.json).
Change the routine once to add a volume step. The tag stays the same.

Use the catalog and SDK from this repository. There is no package registry, interpreter for user scripts, remote run endpoint or plugin loader.
The [catalog](catalog.json) lists each operation's ID, platform, owner, inputs, outputs, requirements,
interaction, allowed contexts and retry policy. The app supplies the handlers. Describing an operation never grants access.

## Try it

In Desktop Mods, use the CLI to inspect the catalog or a file in the checkout.

```sh
mods actions list --json
mods actions info bluetooth.connect-audio --json
mods routines validate shared/actions/examples/connect-earbuds.json --json
mods routines preview shared/actions/examples/connect-earbuds.json --json
mods routines list --json
mods routines run clipboard --dry-run --json
mods routines status --json
mods routines history --json
```

Use `--platform android`, `browser`, `desktop` or `obsidian` to narrow discovery.
A preview shows both branches and expands nested calls. Run works on active desktop routines.
Other apps run their own routines locally. A dry run never invokes a handler.

For a personal library put one file per ID under `routines/<platform>/<id>.json` in the private
configuration checkout. Keep the folder and ID equal to the corresponding JSON fields.
To review all sources use `mods routines validate --json`, then `mods routines preview ID --json`.
Review the diff and `mods config publish --dry-run --json` before using `mods config publish`.
Only the publishing computer holds the signing key. Keep `routines/published/` generated.
Restore older source and publish a **new** revision to roll back an edit.

For local-only use, create routines in each app. For example, `mods routines add "Check dictation" kol.status --json`
returns a local ID you can run with `mods routines run ID --json`. Kol is optional.
Use `mods routines disable ID`, `enable ID` or `remove ID` to manage local routines.
Disabling a child also blocks routines that call it.

## Author a routine

This example checks Kol using its published command. Starting dictation is conditional on Kol being installed and idle.

```json
{
  "version": 1,
  "id": "dictate",
  "name": "Start dictation if idle",
  "platform": "desktop",
  "steps": [
    { "action": "kol.status", "saveAs": "state" },
    {
      "if": { "result": "state.available", "equals": true },
      "then": [
        {
          "if": { "result": "state.recording", "equals": false },
          "then": [{ "action": "kol.start" }]
        }
      ]
    }
  ]
}
```

See [examples](examples) for each app and [the shared test program](tests/contract.json) for typed calls.
Use [routine-v1.json](schema/routine-v1.json) in an editor. Semantics, capabilities and graph limits are checked by the SDK.

* A name is at most 80 characters and an optional description at most 240. IDs and argument names begin with a lowercase ASCII letter, followed by up to 62 lowercase letters, digits or hyphens.
* Declare `inputs` as a map of names to types. Supply exactly those fields to `call` in `parameters`, or as JSON with `--inputs` to `run`. Use `{"result":"input.value"}` for a parameter reference.
* `bool` accepts JSON booleans. `percent`, `minutes` and `seconds` accept integers in 0–100, 1–1440 and 1–86400. `device`, `app`, `url`, `group`, `vault` and `note` take short aliases with the ID syntax. Bind each alias to its real resource in the receiving app.
* `saveAs` adds `alias.ok` plus declared outputs on success. Use `onError: "continue"` and branch on `alias.ok` to provide recovery. Reading an unavailable output stops with `missing-result`. Names are local to the current path. Branch-local values and child results do not escape.
* Conditions use exact typed equality and an optional `else`. Each path and call is validated before invocation. At most 100 routines, 100 expanded steps per root counting both branches, depth 8 including the root, and no cycles.
* `delayMs` is 1–15000. `timeoutMs` is 100–25000, default 15000, including retries. Only a retryable descriptor and an explicit `retryable` result permit another attempt, at most twice with 300 ms pauses. Cancellation, permission rejection (`not-allowed`) and timeout stop the run even with `continue`. They cannot undo a completed side effect.
* Reports retain routine ID, source, duration, outcome and per-action codes and durations. A recovered failure yields `partial`. Hosts store up to 200 recent runs locally. Parameters, output values and error details stay out of history.

## Integrate an action

1. Add a stable ID and typed metadata to [catalog.json](catalog.json) following [the descriptor schema](schema/catalog-v1.json).
   Keep `ok` reserved for the runner. Add the action to the host's fixed handler table and reuse the owning mod.
   Retain existing public IDs, permission prompts, enable switches and platform checks.
2. Construct a library from the bundled catalog and data. Validate the candidate together with local routines before activation.
   Display requirements, unresolved aliases and the preview before binding a trigger.
3. For each invocation recheck grants, disabled actions, resource identity, context and cancellation.
   Bound blocking operations by the remaining time. Return exactly the declared outputs or a short error code.
   Keep executable paths, command lines, credentials, device identifiers, URLs and private history outside the files.
4. Add a fixture and a test in the owning app. Cover disabled, unavailable, denied, cancelled and repeated runs.

| Consumer | Entry points | Native dependencies |
| --- | --- | --- |
| TypeScript | [library, localLibrary, inspectPublication](typescript/index.ts) | Structured clone, AbortSignal, Web Crypto |
| Kotlin | [Library](kotlin/Library.kt), [verifyBundle](kotlin/Bundle.kt) | kotlinx.serialization JSON and coroutines, JCA |
| Python | [validate, preview, run](python/mods_actions.py), [sign, verify](python/action_bundle.py) | Standard library for execution, cryptography for publication |

## Deliver configuration

Every recipient approves a publisher fingerprint on first use. Compare it with `mods routines status --json` on the publisher.
An approved signed revision can change what a previously bound ID does on its **next local trigger**.
Keep preview enabled on tags where that matters. Bundles cannot create grants, link a tag, assign a shortcut or start work.

* On a second Desktop, sync the private configuration and run `mods routines trust FINGERPRINT` after checking the publisher.
* In Browser Mods, open Routines and connect Desktop Mods. Approve that browser profile and then routine delivery in Desktop Mods. Alternatively import the signed Browser file.
* On Android, import the Android file or select a paired Desktop with preferences access and separate routine sharing enabled. The direct receiver or Relay must support the routine channel.
* For a vault with Obsidian Mods installed, approve its local folder in Desktop Mods and review delivery in the plugin. Manual signed import also works on mobile.
* On Desktop use `mods routines share DEVICE_ID` or `share-vault PATH`, `unshare DEVICE_ID` or `unshare-vault PATH`. `mods routines deliver` retries delivery to approved destinations. Stopping delivery leaves previously accepted local copies usable. Disconnect in the receiving app to remove the managed copy.

[Publication v1](schema/publication-v1.json) signs the exact UTF-8 payload bytes using RSASSA-PKCS1-v1_5 with SHA-256.
The envelope contains standard padded Base64 of the SPKI DER RSA public key (2048–4096 bits), signature and payload.
The publisher ID is lowercase hex SHA-256 of the DER. The payload contains version 1, platform, integer revision and routines.
Use a strictly increasing revision up to 2⁵³−1. Keep payloads within 256 KiB, envelopes within 384 KiB and Browser and Android files within 64000 bytes for delivery.
Treat an identical revision as unchanged. Reject changed contents at an existing revision, rollback, wrong scope, failed verification and incompatible references.
Apps keep the last accepted library when offline. Unpairing stops delivery independently of the local library.

## Test from the repository root

```sh
(cd shared && npm test)
python3 -B -m unittest discover -s shared/actions/tests
(cd apps/android && ./gradlew :core:test)
```

The Python signature tests use the Desktop runtime lock. The fixtures use synthetic data and public verification keys only.
The SDK is covered by the [shared MIT license](../LICENSE).
