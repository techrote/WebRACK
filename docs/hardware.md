# Physical DSP fabric — proposal v0

Existing repositories to inspect at exact commits before integration: [USBaudio-ESP32S3](https://github.com/techrote/USBaudio-ESP32S3), [WiDAC](https://github.com/techrote/WiDAC-ESP32S3-SDR), [SDR8266](https://github.com/techrote/SDR8266). Also investigate CYD and FM-1 VIBEWARE compatibility. Do not assume any unverified firmware capability or protocol. Keep donor repositories unchanged without separate permission.

## Discovery and control
Web Serial is a permission-gated control channel. Initial app requests an individual port and lists authorised port metadata only. No open or writes. A future adapter explicitly opens selected ports, verifies a versioned handshake and reads a bounded manifest; never probe arbitrary serial devices, toggle reset lines deliberately or flash automatically. Provide connect/disconnect, reconnect and explicit permission revocation guidance.

Proposed framing for negotiated WebRACK firmware only: newline-delimited UTF-8 JSON control frames (max 16 KiB), version, monotonically assigned request ID, type, payload. Cap parse length and rate; reject unknown schema, duplicate/stale sequence IDs, oversized arrays, NaN and invalid parameters. Responses correlate by request ID; timeouts and disconnection are explicit. Protocol proposal is NOT the existing firmware protocol. Negotiate capabilities before commands.

Messages: hello/version, manifest/get, parameter/get/set with stable IDs, state/get/set, note/event batches (sample-domain timestamps only when supported), transport/start/stop, telemetry/get, error, heartbeat. Do not send unknown or destructive messages. Pair sample counters with host monotonic timing, fit drift and report residual jitter. Reconnect requires device identity and state reconciliation; fail closed on incompatible firmware.

## Audio path
Compare native USB Audio Class device routing + CDC control against native USB CDC bulk PCM framing and vendor USB bulk. Do not conflate UART adapter baud rate with native USB throughput. At 48 kHz stereo PCM16 payload is 192,000 bytes/s one way, 384,000 bytes/s duplex before framing/USB overhead. USB full-speed theoretical line rate does not prove usable bandwidth. For multiple devices, measure OS/browser device selection, audio capture permissions, clock mismatch, latency, drops and simultaneous control traffic. Disable echo cancellation/AGC where supported and check actual settings. AudioWorklet must never block waiting for hardware; worker-side bounded buffering, monotonic sequence numbers, ASRC/drift correction, underflow concealment or mute and safe hot-unplug required.

## Manifests
See schema and example. IDs, firmware identity, port kind/channel count/sample rates, control parameters with units, ranges, defaults and supported audio transports. Schema validation alone is not trust or capability proof; verify behaviour. Browser-native surrogate modules are labelled simulated, never presented as actual hardware. Expose CPU/load, RAM, xruns, transport latency and temperature only when actual telemetry exists.

## Qualification
Mock transport: framing, partial reads, bad frames, bounded memory, retries, hot unplug, drift. Physical: actual board/firmware hash and descriptors; duplex PCM identity, control while streaming, note onset timing, loopback p50/p99, 30-minute sustained test and recovery. Start with one instrument and one effect, then multi-device and WiDAC. User selects physical audio device and confirms actual board test. No firmware download/flash by default.
