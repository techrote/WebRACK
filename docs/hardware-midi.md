# Physical MIDI in the common rack

**Experimental / Draft / HOLD. Physical MIDI transmission, instrument response and audible capture remain NOT-RUN.** The adapter and integration helper execute deterministic Web MIDI fixtures. They create an event-only device: no AudioNode, generated sound or physical audio connection is implied by selecting MIDI.

## Selection and persistence

The hardware panel requests MIDI access only through **Allow MIDI outputs**, with SysEx disabled. **Use MIDI output** explicitly opens the selected output and awaits the optional common-rack binding callback. That callback may start the AudioWorklet engine in response to the same user action. Passive enumeration, connection status, project import, page reload and reconnection notifications cannot start audio or attach the saved port automatically.

The retained device has type `midi-output`, backend `web-midi`, one `notes` input and no audio ports. Its output name, manufacturer, advertised version and browser port ID are descriptive metadata. They do not authenticate firmware. Browser port IDs are advisory when moving a project to another browser or machine. One physical MIDI output is active at a time; explicit reselection preserves the saved note routing and pattern while replacing the selected identity.

An unavailable saved device remains in the project. Connecting it requires a fresh explicit selection. USB audio capture is a separate operation through **Open input**, initially at zero monitor gain. See the [physical owner procedure](hardware.md#capture-a-physical-synth) for the selected Copperline UAC and MIDI images.

## Timing contract

The engine calls `onNote(note, on, velocity, {frame})` with an absolute AudioContext sample frame and normalized velocity. The adapter sends standard MIDI channel-1 Note On/Off messages with integer velocity 0–127. It maps the sample frame into a DOM performance timestamp using:

```text
performanceTime + (frame / sampleRate - contextTime) * 1000
```

Here `contextTime` and `performanceTime` come from the same actual `AudioContext.getOutputTimestamp()` result. This follows the Web Audio specification's clock mapping. Before a valid output anchor is available, or when an anchor is stale/invalid, the adapter uses `performance.now() + (frame / sampleRate - currentTime) * 1000` and reports **current-time-estimate**. It does not silently label that fallback as measured output timing. [Web Audio clock contract](https://www.w3.org/TR/2026/WD-webaudio-1.1-20260922/#dom-audiocontext-getoutputtimestamp).

Web MIDI accepts a DOM performance timestamp for queued sends; a past timestamp requests immediate delivery, and equal timestamps preserve call order. The adapter clamps late events to the current performance time and counts their lateness. Its default maximum future horizon is **1000 ms**, with at most **256 pending events**. A full queue clears pending work, releases owned notes and surfaces a fault. These are bounded scheduling policies, not measured USB timing. [Web MIDI send/clear contract](https://www.w3.org/TR/2026/WD-webmidi-20261130/#midioutput).

The generous one-second bound accommodates the existing PULSE gate at slow tempo. It does not add one second of latency to events: each event retains its calculated timestamp. Output mapping aligns the host clocks; MIDI driver scheduling, wire delivery, device processing, synth envelopes and a separately captured UAC return contribute additional unknown latency. No automatic physical compensation is claimed. Browser playback/capture latency fields are not a substitute for loopback measurement.

## Ownership, Panic and failure

The adapter retains ownership of a sounding note while a future Note Off is queued. Panic first clears queued MIDI messages and then sends Note Off only for pitches owned or scheduled by this instance. This prevents cancelling the future release while forgetting the still-sounding note. It does not broadcast CC120/123, change presets, send SysEx or reset a device. Repeated uses of the same pitch are reference-counted per session (maximum 16 logical owners per pitch). Web MIDI still transmits ordinary channel-1 MIDI rather than independently addressed MIDI-2 voices. An early live note interposed before a queued sequencer release forces a bounded clear and chronological replay of this port's future schedule. This may affect other applications sharing the same MIDIOutput: a physically shared output must be considered exclusively owned during this session. The adapter does not offer isolation from external players.

Stop, graph removal, context suspension and helper destruction release the binding's owned notes and port. Hot-unplug also closes the disconnected MIDI port, cancelling its pending automatic reopen. A later physical reconnection does not reactivate the saved binding. A stale disposer checks both its captured output and connection generation, plus binding ownership, before touching resources, so it cannot close a newer explicit selection.

The controller also fences overlapping selections of the same native MIDIPort object. An older open completion cannot close a newer active or still-opening selection, and reopening waits for an earlier close of that port to finish. Focused regressions cover these cases plus late-open, stalled-close and permission deadlines. A host operation that does not settle within eight seconds is surfaced as a failure rather than blocking the rack indefinitely. These guards operate independently of the panel's disabled Use button during a selection.

Only the engine's active owner receives callbacks. MIDI queue overflow, invalid scheduling and driver exceptions are surfaced to that owner; the local rack remains independent. A failed physical transmission has no device acknowledgement. A disconnected instrument may retain firmware-specific behavior that software cannot verify here.

## Integration API

```js
import {createMidiRackDevice} from './runtime/midi-device.js';

const midiRack = createMidiRackDevice({
  getMidi: () => panel.midi,
  getEngine,
  getProject,
  ensureAudio,
  upsertDevice,
  onState,
  onError
});

// Pass this callback when mounting the hardware panel:
// onMidiState: state => midiRack.onMidiState(state)
```

The panel sends `explicitSelection:true` only from **Use MIDI output** and awaits that callback. Passive notifications carry `false`. `attachSelected()` never requests permissions or chooses a port. The helper uses `engine.attachEventDevice(id,{owner,onNote,onPanic,dispose,state:'active'})` and guarded `engine.detachEventDevice(id,{expectedOwner,dispose:false})`.

The owner token is an in-memory object, not project state. The engine's disposal callback releases physical resources directly and does not await a graph detachment that could be waiting for that same disposer. `snapshot()` exposes current state and clock/queue counters. **MIDI timing & ownership → Read MIDI timing** shows the adapter diagnostics without initiating a connection.

## Developer evidence

```sh
node --test test/hardware-midi.test.js
WR_BROWSER_BINARY=/path/to/chromium python test/hardware-midi-browser.py
```

The [historical deterministic receipt](../evidence/hardware/midi-unit-test.tap) records 21 passing cases on its source checkpoint covering exact clock conversion, startup/stale-anchor fallback, late events, queue pressure, future release ownership, equal-time chords, driver failure, unplug/reopen, overlapping same-port opens/closes, preserved descriptions, passive status, event-only attachment, muted notes, stale disposal and Stop during asynchronous project preparation. Fixtures deliberately identify their output as **TEST FIXTURE / NOT HARDWARE**. They do not establish physical USB operation.

The [actual Chromium receipt](../evidence/hardware/midi-browser-result.json) records ten passing common-rack scenarios against clean cumulative commit `149a4e27a8775d5821fef2df8d170ce3e965d158`. The server, UI, sequencer, AudioWorklet, sample clock and adapter are real; only Web MIDI access/output is replaced by the [explicit fixture](../research/hardware/midi-browser-fixture.js). The fixture never generates PCM and blocks physical HID, Serial and audio permission calls. The receipt records all selected source hashes, exact test/fixture hashes, sample-frame callbacks and outgoing timestamped MIDI messages.

The scenarios cover permission-only enumeration, explicit event-only attachment, live keyboard, PULSE future releases/Panic, mute, unplug and explicit reopen, stale-key ownership, diagnostics, export/Stop, and passive reload. No AudioWorklet PCM input or MediaStream source is introduced. This short run reported output-timestamp mapping with zero fallback, late-event, queue-drop or send-failure counts; that observation is neither a sustained scheduling guarantee nor a physical latency measurement. The [screenshot](../evidence/hardware/midi-workstation-chromium.png) identifies the test output visibly.

An earlier pointer step failed because the fixed status footer covered the centre of C3 at 1440×1000. Its [failure receipt](../evidence/hardware/midi-pointer-overlap-result.json) and [screenshot](../evidence/hardware/midi-browser-pointer-failure.png) are retained. The MIDI binding remained active with no fault. The passing ownership test clicks the visible key surface and asserts `elementFromPoint` resolves to C3 before sending the real pointer event. This preserves the interaction requirement while making the discovered layout problem reviewable.

Run from the cumulative checkout, or set `WR_RACK_ROOT=/path/to/cumulative/WebRACK` from a specialist worktree. The harness starts its own non-isolated loopback server, checks that selected source files remain unchanged during execution, and writes the JSON receipt and screenshot. Python Playwright and an installed Chromium are developer dependencies only. The ordinary owner launch needs neither.


## Corrective programme — current qualification

The corrective branch adds deterministic overlapping-pitch, scheduled/live arbitration, host queue reprogramming, stalled-permission, delayed-open and delayed-close fixtures. These run in both Linux and Windows Node CI; the earlier 21-case receipt above remains historical and does not itself qualify the new changes.

A browser MIDI output has no note-instance identifiers, so simultaneous same-pitch retriggers are coalesced while ownership is positive and the physical Note Off is deferred until the final owner releases it. This intentionally sacrifices retrigger articulation in favour of preventing premature silencing. No assertion of multi-client MIDI scheduling safety is made; the selected port should not be shared with a separate sequencer application during use. Physical synthesizer envelope and release behaviour still require owner evaluation.
