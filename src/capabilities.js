// Capability checks never request permission or open an audio/device connection.
export function detectCapabilities(scope=globalThis){
  const nav=scope.navigator||{},Ctx=scope.AudioContext||scope.webkitAudioContext;
  let wasm=false,simd=false;
  try{
    wasm=typeof scope.WebAssembly?.validate==="function";
    // A module returning a v128.const, validated only, never executed.
    simd=wasm&&scope.WebAssembly.validate(new Uint8Array([0,97,115,109,1,0,0,0,1,5,1,96,0,1,123,3,2,1,0,10,22,1,20,0,253,12,...Array(16).fill(0),11]));
  }catch{}
  const isolated=scope.crossOriginIsolated===true;
  return Object.freeze({secureContext:scope.isSecureContext===true,audio:typeof Ctx==="function",
    audioWorklet:typeof scope.AudioWorkletNode==="function",wasm,wasmSIMD:simd,
    sharedMemory:isolated&&typeof scope.SharedArrayBuffer==="function",crossOriginIsolated:isolated,
    serial:typeof nav.serial?.requestPort==="function",hid:typeof nav.hid?.requestDevice==="function",
    midi:typeof nav.requestMIDIAccess==="function",mediaCapture:typeof nav.mediaDevices?.getUserMedia==="function",
    outputSelection:typeof Ctx?.prototype?.setSinkId==="function",
    mediaOutputSelection:typeof scope.HTMLMediaElement?.prototype?.setSinkId==="function",
    audioRecording:typeof scope.MediaRecorder==="function"});
}

export function backendSupport(c=detectCapabilities()){
  return [
    {id:"audio-worklet",name:"Browser DSP",available:c.audio&&c.audioWorklet,stage:"implemented",reason:c.audioWorklet?"Local worklet; shared memory not required":"AudioWorklet unavailable"},
    {id:"web-audio",name:"Web Audio reference",available:c.audio,stage:"implemented",reason:"Explicit reduced-feature reference path"},
    {id:"boxedwine",name:"Windows VST experiment",available:c.audioWorklet&&c.wasm&&c.sharedMemory,stage:"optional",reason:"Requires separately installed pinned 32-bit runtime and explicit start"},
    {id:"esp32s3",name:"Physical DSP",available:c.serial||c.hid||c.midi,stage:"experimental",reason:"Device permission and matching firmware required; audio transport is separate"},
    {id:"web-midi",name:"Physical MIDI notes",available:c.midi,stage:"experimental",reason:"Explicitly selected output; event-only device with separate audio capture and unmeasured physical latency"},
    {id:"wam",name:"WAM plugins",available:false,stage:"planned",reason:"No WAM adapter installed"},
    {id:"webclap",name:"WebCLAP plugins",available:false,stage:"planned",reason:"No WebCLAP adapter installed"},
    {id:"native-bridge",name:"Native companion",available:false,stage:"planned",reason:"No companion installed"},
    {id:"network-dsp",name:"Network audio",available:false,stage:"planned",reason:"Native UDP is not exposed to this browser app"}
  ];
}
