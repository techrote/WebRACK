// Hardware descriptions are data. No supplied code, URLs or markup are executed.
export const MANIFEST_VERSION = 1;
export const MAX_MANIFEST_BYTES = 32768;
export const CONTROL_PROTOCOL = "webrack-control";
const idPattern = /^[A-Za-z0-9_-]{1,64}$/;
const kinds = new Set(["audio", "midi", "cv", "event", "clock", "gate"]);
const transports = new Set(["serial-control", "hid-control", "midi-control", "usb-audio", "usb-cdc-pcm", "usb-vendor-bulk", "network-audio", "simulation"]);
const own = (v, k) => Object.hasOwn(v, k);
const fail = message => { throw new Error(message); };
const object = v => v !== null && typeof v === "object" && !Array.isArray(v);
const label = (v, max = 128) => typeof v === "string" && v.length > 0 && v.length <= max && !/[\x00-\x1F]/.test(v);
const identifier = v => typeof v === "string" && idPattern.test(v) && !["__proto__", "constructor", "prototype"].includes(v);

export function validateManifest(value) {
  if (!object(value)) fail("Device manifest must be an object");
  const encoded = JSON.stringify(value);
  if (new TextEncoder().encode(encoded).byteLength > MAX_MANIFEST_BYTES) fail("Device manifest exceeds 32 KiB");
  if (value.version !== MANIFEST_VERSION) fail("Unsupported device manifest version");
  if (!identifier(value.deviceId) || !label(value.name) || !label(value.firmware)) fail("Invalid device identity");
  if (!object(value.protocol) || !identifier(value.protocol.id) || !Number.isInteger(value.protocol.version) || value.protocol.version < 1 || value.protocol.version > 255) fail("Invalid control protocol identity");
  if (!Array.isArray(value.ports) || value.ports.length > 32 || !Array.isArray(value.parameters) || value.parameters.length > 128) fail("Device capability limits exceeded");
  const portIds = new Set();
  const ports = value.ports.map(p => {
    if (!object(p) || !identifier(p.id) || portIds.has(p.id) || !["input", "output"].includes(p.direction) || !kinds.has(p.kind) || !Number.isInteger(p.channels) || p.channels < 1 || p.channels > 32) fail("Invalid or duplicate device port");
    portIds.add(p.id);
    const out = {id:p.id, direction:p.direction, kind:p.kind, channels:p.channels};
    if (own(p, "sampleRates")) {
      if (!Array.isArray(p.sampleRates) || p.sampleRates.length > 8 || new Set(p.sampleRates).size !== p.sampleRates.length || p.sampleRates.some(x => !Number.isInteger(x) || x < 8000 || x > 192000)) fail("Invalid sample rates");
      out.sampleRates = [...p.sampleRates];
    }
    return out;
  });
  const parameterIds = new Set();
  const parameters = value.parameters.map(p => {
    if (!object(p) || !identifier(p.id) || parameterIds.has(p.id) || !label(p.label) || !Number.isFinite(p.min) || !Number.isFinite(p.max) || p.min >= p.max || !Number.isFinite(p.default) || p.default < p.min || p.default > p.max) fail("Invalid or duplicate parameter");
    parameterIds.add(p.id);
    const control = p.control ?? "range";
    if (!["range", "select", "toggle"].includes(control)) fail("Unsupported parameter control");
    const out = {id:p.id, label:p.label, min:p.min, max:p.max, default:p.default, control};
    if (own(p, "unit")) { if (typeof p.unit !== "string" || p.unit.length > 32) fail("Invalid parameter unit"); out.unit = p.unit; }
    if (own(p, "step")) { if (!Number.isFinite(p.step) || p.step <= 0 || p.step > p.max - p.min) fail("Invalid parameter step"); out.step = p.step; }
    if (control === "toggle" && (p.min !== 0 || p.max !== 1 || ![0,1].includes(p.default))) fail("Invalid toggle range");
    if (control === "select") {
      if (!Array.isArray(p.choices) || p.choices.length < 2 || p.choices.length > 64 || p.choices.some(c => !label(c, 64)) || p.min !== 0 || p.max !== p.choices.length - 1 || !Number.isInteger(p.default)) fail("Invalid parameter choices");
      out.choices = [...p.choices];
    }
    return out;
  });
  if (!Array.isArray(value.transports) || value.transports.length < 1 || value.transports.length > 8 || new Set(value.transports).size !== value.transports.length || value.transports.some(t => !transports.has(t))) fail("Invalid device transports");
  const capabilities = {};
  if (!object(value.capabilities)) fail("Missing device capabilities");
  for (const key of ["notes", "presets", "state", "telemetry"]) {
    if (typeof value.capabilities[key] !== "boolean") fail("Invalid capability " + key);
    capabilities[key] = value.capabilities[key];
  }
  const result = {version:1, deviceId:value.deviceId, name:value.name, firmware:value.firmware, protocol:{id:value.protocol.id, version:value.protocol.version}, ports, parameters, transports:[...value.transports], capabilities};
  if (own(value, "latencyFrames")) { if (!Number.isInteger(value.latencyFrames) || value.latencyFrames < 0 || value.latencyFrames > 192000) fail("Invalid declared device latency"); result.latencyFrames = value.latencyFrames; }
  return result;
}

export function validateParameter(manifest, id, value) {
  const p = manifest.parameters.find(item => item.id === id);
  if (!p || !Number.isFinite(value) || value < p.min || value > p.max || (p.control !== "range" && !Number.isInteger(value))) fail("Invalid parameter value: " + id);
  return value;
}

export function validateState(manifest, state) {
  if (!object(state) || Object.keys(state).length !== manifest.parameters.length) fail("State must contain every parameter exactly once");
  const result = Object.create(null);
  for (const p of manifest.parameters) {
    if (!own(state, p.id)) fail("Missing parameter state: " + p.id);
    result[p.id] = validateParameter(manifest, p.id, state[p.id]);
  }
  return result;
}

export const SIMULATED_MANIFEST = Object.freeze({
  version:1, deviceId:"simulated_s3_001", name:"S3 CONTROL LAB", firmware:"SIMULATION ONLY / WR-001",
  protocol:{id:CONTROL_PROTOCOL, version:1},
  ports:[{id:"notes", direction:"input", kind:"midi", channels:1},{id:"out", direction:"output", kind:"audio", channels:2, sampleRates:[48000]}],
  parameters:[
    {id:"level", label:"Level", min:0, max:0.5, default:0.15, step:0.01, unit:"linear", control:"range"},
    {id:"tone", label:"Tone", min:80, max:8000, default:1800, step:10, unit:"Hz", control:"range"},
    {id:"preset", label:"Preset", min:0, max:2, default:0, control:"select", choices:["Copper dusk", "Glass corridor", "Low orbit"]}
  ],
  transports:["simulation"], capabilities:{notes:true, presets:true, state:true, telemetry:true}, latencyFrames:256
});
