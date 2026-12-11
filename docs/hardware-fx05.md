# FX-05 equivalent browser DSP reference

**Experimental / Draft / HOLD.** WebRACK contains an executable browser port of the actual FX-05 stereo feedback delay. Its PCM16 output matches the selected native source exactly in the retained fixtures. Physical ESP32-S3 execution, USB continuity, end-to-end latency and listening remain NOT-RUN.

## Source and rights

The selected donor is [USBaudio-ESP32S3](https://github.com/techrote/USBaudio-ESP32S3/tree/3f659e7c30aada1b6a6c9ab0991878cbc7248a7d), commit `3f659e7c30aada1b6a6c9ab0991878cbc7248a7d`, tree `8a36906a093a805bfc54a9d01f593761b8ef9fa4`. Only `specimens/fx/FX-05-stereo-delay/dsp.hpp` is adapted. Its adjacent MIT licence explicitly covers that DSP source, native tests and computational study. This does not grant a licence to the complete firmware or its dependencies.

| Selected file | SHA-256 |
|---|---|
| `dsp.hpp` | `2d3b27d351af466832b6811d334a9ae364d2e570e0349205023e57ab6e9e1614` |
| `LICENSE` | `110e9454f4ac5b85cd9dd785ac2573ac8f2ebbdb81113cb9595c57307601d5b8` |

The [browser module](../src/dsp/embedded-delay.js) retains the original copyright, MIT grant and disclaimer, plus browser-adaptation attribution. No donor repository, firmware image or transport implementation was changed. The native comparison harness includes the header from an independently pinned checkout and verifies its bytes against the Git object before compiling.

## Executable contract

`FX05Delay` operates at exactly 48 kHz with stereo PCM16 history. It allocates 131,072 bytes of history, plus small control/runtime state. Constructor allocation and bounded reset operations are separate from processing. Sample processing performs no buffer allocation, I/O, locks or asynchronous work.

```js
import {FX05Delay} from "../src/dsp/embedded-delay.js";
const delay = new FX05Delay({sampleRate: 48000});
delay.setPreset(2);
delay.reset();
delay.processPlanar(inputL, inputR, outputL, outputR, frames);
// Sample-wise hosts can instead call:
delay.processSampleFloat(left, right);
const processedLeft = delay.floatOutputL;
const processedRight = delay.floatOutputR;
```

`process(Int16Array, Int16Array, frames)` accepts interleaved PCM16 and supports exact in-place operation. Partial buffer overlap is rejected. `processPlanar()` and `processSampleFloat()` quantize at the same PCM16 input/output boundary; bypass is an exact PCM16 copy, not an identity operation on arbitrary unquantized float input. Consecutive one-frame calls preserve the same delay and smoothing state as a block call.

`setParams()` accepts a complete native parameter description: `left_ms`, `right_ms`, `feedback`, `cross_feedback`, `wet`, `damping`, `input_gain`, `output_gain`, and `interpolation` (0 linear, 1 nearest). Missing fields use native defaults. Invalid/non-finite controls follow the native clamp/default rules. `getParams()` returns target controls; it does not serialize the delay tail. A restored control state plus `reset()` therefore starts with empty history.

The three presets are Stereo echo, Slapback and Evolving cross echo. `setPreset()` changes targets with native smoothing. Call `reset()` after it at a processing boundary to mirror the existing firmware's preset transition. Both `setBypass()` transitions clear history. Controls and processing require one owner. Reset is bounded by the fixed history size; it is not a general interrupt-safe operation.

The port preserves the native 0.25-frame-per-frame delay slew, float32 control smoothing, stereo feedback matrix, damping, fractional interpolation, bounded PCM history and truncating history quantization. Explicit `Math.fround` operations match scalar C++ float expression boundaries with fused contraction disabled. The intentional echo time is an effect parameter, separate from transport latency compensation.

## Numerical and actual-browser evidence

The [native comparison receipt](../evidence/hardware/fx05-native-comparison.json) records compiler, flags, CPU, source hashes, input/output SHA-256 values and every result. Twelve cases cover 6,413,824 stereo frames: silence, separate channel impulses, all three preset sweeps, sample-indexed automation/bypass/reset at 128/256/512 frames, every PCM code under bypass, invalid controls/full-scale input, planar non-finite input and 120 seconds of maximum-feedback decay. All 12,827,648 output samples match with **zero PCM-count difference**. The maximum-feedback tail reaches exact silence; no subnormal native state was reported.

The [Chromium AudioWorklet receipt](../evidence/hardware/fx05-browser-result.json) independently runs the port inside an actual offline AudioWorklet. Stereo impulse and exhaustive bypass render hashes match the native outputs at 48 kHz. These are offline executions. The recorded wall times are not callback deadline measurements, device latency or sustained live playback qualification.

The [unit receipt](../evidence/hardware/fx05-unit-test.tap) provides eight self-contained checks, including analytic impulse timing, alternating geometric feedback, every bypass PCM code, tail clearing, invalid inputs and sample-wise/block agreement. These run without a compiler or donor checkout.

```sh
node --test test/embedded-delay.test.js
node research/hardware/qualify-fx05.mjs /path/to/pinned/USBaudio-ESP32S3
WR_BROWSER_BINARY=/path/to/chromium python test/embedded-delay-browser.py
```

The comparison requires a native C++17 compiler (`g++` by default, or `CXX`) and temporary fixture space. The browser check additionally requires Python Playwright and Chromium. These developer checks are optional; using the browser module requires neither compiler nor donor repository.

Physical comparison should begin with one identified FX-05 image, matched preset/reset state and retained input/return recordings. The OS route may resample or apply gain, so matching native hashes does not establish bit-exact physical USB transport. A useful physical test must separately record format settings, clock/latency behavior, firmware counters, bypass integrity and audible results.
