import {createHardwareController} from "./controller.js";
import {HID_PROFILES} from "./hid.js";
import {BrowserAudioDevices,hardwareCapabilities} from "./audio-devices.js";
import {HardwareMidiOutput} from "./midi.js";

function el(tag,attrs={},text){const node=document.createElement(tag);for(const [key,value]of Object.entries(attrs)){if(key==="class")node.className=value;else if(key.startsWith("aria-"))node.setAttribute(key,value);else node[key]=value;}if(text!==undefined)node.textContent=text;return node;}
function button(label,action){const node=el("button",{type:"button"},label);node.addEventListener("click",action);return node;}
function option(value,text){return el("option",{value},text);}
function field(label,control){const wrapper=el("label",{class:"hw-field"});wrapper.append(el("span",{},label),control);return wrapper;}
function download(name,value){const blob=new Blob([JSON.stringify(value,null,2)],{type:"application/json"}),url=URL.createObjectURL(blob),a=el("a",{href:url,download:name});a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}

/** Mount once. getAudioContext must return the currently running rack context. */
export function mountHardwarePanel(host,{getAudioContext=()=>null,onDeviceChange=()=>{},onAudioSource=null,getAudioSend=null,onAudioState=()=>{},onMidiState=()=>{}}={}){
  if(!host)throw Error("Hardware panel needs a host element");
  if(!document.querySelector("link[data-webrack-hardware]")){const link=el("link",{rel:"stylesheet",href:new URL("hardware.css",import.meta.url).href});link.dataset.webrackHardware="true";document.head.append(link);}
  host.replaceChildren();host.classList.add("hardware-panel");
  const caps=hardwareCapabilities();let disposed=false,lastManifest=null,forceControlSync=false;
  const header=el("div",{class:"hw-heading"}),stateBadge=el("span",{class:"hw-status"},"DISCONNECTED"),title=el("div");
  title.append(el("span",{class:"hw-eyebrow"},"EXTERNAL INSTRUMENTS & PROCESSORS"),el("h3",{},"PHYSICAL I/O STATION"));header.append(title,stateBadge);
  const message=el("p",{class:"hw-message",role:"status"},"Choose a transport. Hardware access starts only when you connect.");
  const columns=el("div",{class:"hw-columns"}),controlSide=el("section",{class:"hw-block"}),audioSide=el("section",{class:"hw-block"});
  const profile=el("select",{"aria-label":"Hardware connection profile"});profile.append(option("simulation","Control simulator — no hardware"));for(const p of HID_PROFILES)profile.append(option(p.id,p.name));profile.append(option("serial","WebRACK control v1 — custom firmware"));
  const description=el("p",{class:"hw-help"});
  const serialConfirmation=el("input",{type:"checkbox"}),confirmLabel=field("My selected firmware implements WebRACK control v1",serialConfirmation);confirmLabel.hidden=true;
  const controls=el("div",{class:"hw-device-controls"}),identity=el("p",{class:"hw-identity"},"No device selected");
  const telemetry=el("pre",{class:"hw-telemetry"},"No telemetry received");
  const details=el("details");details.append(el("summary",{},"Device telemetry & connection details"),telemetry);
  const notify=text=>{if(!disposed)message.textContent=text;};
  const run=fn=>async()=>{try{await fn();}catch(error){notify(error.message);}};
  const controller=createHardwareController({onChange:snapshot=>{
    if(disposed)return;
    stateBadge.textContent=snapshot.status.toUpperCase().replaceAll("-"," ");stateBadge.dataset.state=snapshot.status;
    const connected=["simulated","connected-unqualified"].includes(snapshot.status);
    connect.disabled=!!controller.device||snapshot.status==="connecting";
    disconnect.disabled=!controller.device&&snapshot.status!=="connecting";
    unplug.disabled=snapshot.status!=="simulated";refresh.disabled=!connected;
    stateSave.disabled=!connected||!snapshot.manifest?.capabilities.state;stateLoad.disabled=stateSave.disabled;
    profile.disabled=connected||snapshot.status==="connecting";
    if(snapshot.error)notify(snapshot.error);
    if(snapshot.manifest){identity.textContent=snapshot.manifest.name+" · "+snapshot.manifest.firmware;
      if(snapshot.manifest!==lastManifest){lastManifest=snapshot.manifest;renderControls(snapshot.manifest);}
      for(const input of controls.querySelectorAll("[data-param]")){
        input.disabled=!connected;
        if((forceControlSync||document.activeElement!==input)&&Object.hasOwn(snapshot.parameters,input.dataset.param)){
          const value=snapshot.parameters[input.dataset.param];if(input.type==="checkbox")input.checked=!!value;else input.value=String(value);
          const readout=controls.querySelector(`[data-readout="${input.dataset.param}"]`);if(readout)readout.textContent=String(value);
        }
      }
    }
    if(snapshot.telemetry)telemetry.textContent=JSON.stringify(snapshot.telemetry,null,2);
    try{onDeviceChange(snapshot);}catch(error){notify("Rack could not retain device state: "+error.message);}
  }});
  function renderControls(manifest){
    controls.replaceChildren();
    for(const p of manifest.parameters){
      let input;
      if(p.control==="select"){input=el("select",{"aria-label":p.label});p.choices.forEach((name,i)=>input.append(option(String(i),name)));}
      else if(p.control==="toggle")input=el("input",{type:"checkbox","aria-label":p.label});
      else input=el("input",{type:"range",min:p.min,max:p.max,step:p.step||(p.max-p.min)/100,value:p.default,"aria-label":p.label});
      input.dataset.param=p.id;
      const readout=el("output",{},String(p.default));readout.dataset.readout=p.id;
      const wrapper=field(p.label+(p.unit?` / ${p.unit}`:""),input);wrapper.append(readout);controls.append(wrapper);
      input.addEventListener("input",()=>{readout.textContent=String(input.type==="checkbox"?Number(input.checked):Number(input.value));});
      input.addEventListener("blur",()=>controller.emit());
      input.addEventListener("change",run(async()=>{await controller.setParameter(p.id,input.type==="checkbox"?Number(input.checked):Number(input.value));notify(controller.mode==="hid"?"Command sent. The next device report confirms the applied state.":"Device parameter acknowledged.");}));
    }
    if(!manifest.parameters.length)controls.append(el("p",{class:"hw-help"},"This firmware provides read-only telemetry. Audio is routed separately below."));
  }
  const connect=button("Connect simulator",run(async()=>{
    if(profile.value==="simulation")await controller.connectSimulation();
    else if(profile.value==="serial")await controller.connectSerial({confirmedFirmware:serialConfirmation.checked});
    else await controller.connectHid(profile.value);
    notify(controller.mode==="simulation"?"Simulated control link active. No physical board or PCM audio is running.":"Control link connected. Audio and firmware identity require separate owner qualification.");
  }));
  const disconnect=button("Disconnect",run(async()=>{await controller.disconnect();notify("Control device disconnected; its saved project description can remain.");}));disconnect.disabled=true;
  const unplug=button("Simulate unplug",run(async()=>controller.simulateUnplug()));unplug.disabled=true;
  const refresh=button("Read telemetry",run(async()=>controller.telemetry()));refresh.disabled=true;
  const stateSave=button("Save device state",run(async()=>{download("WebRACK-device-state.json",{format:"webrack-device-state",version:1,deviceId:controller.manifest.deviceId,protocol:controller.manifest.protocol,state:await controller.getState()});}));stateSave.disabled=true;
  const file=el("input",{type:"file",accept:"application/json,.json",hidden:true});
  const stateLoad=button("Load device state",()=>file.click());stateLoad.disabled=true;
  file.addEventListener("change",run(async()=>{
    const selected=file.files?.[0];file.value="";if(!selected)return;if(selected.size>32768)throw Error("Device state file exceeds 32 KiB");
    const data=JSON.parse(await selected.text());
    if(data.format!=="webrack-device-state"||data.version!==1||data.deviceId!==controller.manifest?.deviceId||data.protocol?.id!==controller.manifest?.protocol.id||data.protocol?.version!==controller.manifest?.protocol.version)throw Error("State file belongs to a different device or protocol");
    forceControlSync=true;try{await controller.setState(data.state);}finally{forceControlSync=false;}notify("Device state acknowledged.");
  }));
  const actions=el("div",{class:"hw-actions"});actions.append(connect,disconnect,unplug,refresh);
  const stateActions=el("div",{class:"hw-actions"});stateActions.append(stateSave,stateLoad,file);
  function selectedProfile(){
    confirmLabel.hidden=profile.value!=="serial";serialConfirmation.checked=false;
    if(profile.value==="simulation"){connect.textContent="Connect simulator";description.textContent="Exercise discovery, controls, state transfer and unplug recovery with a deterministic fixture. Its audio port is a description, not a live source.";}
    else if(profile.value==="serial"){connect.textContent="Choose serial device";description.textContent=caps.serial?"Only for firmware explicitly implementing this new protocol. The inspected USBaudio and WiDAC firmware use HID or MIDI instead. No reset or flashing is performed.":"Web Serial is unavailable here. Use a supporting Chromium browser for this optional adapter.";}
    else {connect.textContent="Choose USB device";description.textContent=caps.hid?(profile.value==="widac"?"Connect an existing WiDAC Source or Sink for live telemetry. This firmware does not accept control commands; use its ordinary OS audio endpoints.":"Select the matching USBaudio FX image. WebHID controls its actual presets and bypass; OS USB Audio carries the sound."):"WebHID is unavailable here. The simulator and the browser-native rack remain available.";}
  }
  profile.addEventListener("change",selectedProfile);selectedProfile();
  controlSide.append(el("h4",{},"01 / DEVICE CONTROL"),field("Firmware / transport",profile),description,confirmLabel,actions,identity,controls,stateActions,details);

  const audioStatus=el("p",{class:"hw-help"},"Audio capture begins muted. Start the rack before opening an input."),inputSelect=el("select",{"aria-label":"Audio input"}),outputSelect=el("select",{"aria-label":"Audio output"});
  inputSelect.append(option("","Browser-selected input"));outputSelect.append(option("","Default browser output"));
  const audio=new BrowserAudioDevices({getAudioContext,onAudioSource,onChange:data=>{if(disposed)return;audioStatus.textContent=data.status+(data.label?" · "+data.label:"")+(data.settings?" · actual "+(data.settings.sampleRate||"unknown")+" Hz / "+(data.settings.channelCount||"unknown")+" channels":"");if(data.status==="disconnected")monitor.value="0";else if(Number.isFinite(data.level)){if(["monitoring","capturing-muted"].includes(data.status))monitor.value=String(data.level);if(["sending","sending-muted","send-disconnected"].includes(data.status))sendGain.value=String(data.level);}onAudioState(data);}});
  const monitor=el("input",{type:"range",min:0,max:0.5,step:0.01,value:0,"aria-label":"Input monitor gain"});monitor.addEventListener("input",()=>{try{audio.monitorLevel(Number(monitor.value));}catch(error){monitor.value="0";notify(error.message);}});
  async function listAudio(){const devices=await audio.list();const old=inputSelect.value;inputSelect.replaceChildren(option("","Browser-selected input"));outputSelect.replaceChildren(option("","Default browser output"));for(const d of devices){if(d.kind==="audioinput")inputSelect.append(option(d.deviceId,d.label));else outputSelect.append(option(d.deviceId,d.label));}if([...inputSelect.options].some(o=>o.value===old))inputSelect.value=old;}
  const capture=button("Open input",run(async()=>{await audio.capture(inputSelect.value);monitor.value="0";await listAudio();notify("Input opened at zero monitor gain. Verify the selected endpoint, then raise Monitor deliberately.");}));
  const releaseInput=button("Release input",()=>audio.disconnect());
  const list=button("List authorised audio",run(listAudio));
  const chooseOutput=button("Choose output",run(()=>audio.chooseOutput()));
  const applyOutput=button("Use listed output",run(()=>audio.setOutput(outputSelect.value)));
  capture.disabled=!caps.audioCapture;chooseOutput.disabled=!caps.audioOutputChooser||!caps.audioContextSink;applyOutput.disabled=!caps.audioContextSink;
  const audioActions=el("div",{class:"hw-actions"});audioActions.append(capture,releaseInput,list);
  const outActions=el("div",{class:"hw-actions"});outActions.append(chooseOutput,applyOutput);
  audioSide.append(el("h4",{},"02 / USB AUDIO ROUTING"),el("p",{class:"hw-help"},"Select an OS audio endpoint for a synth, effect or WiDAC device. Serial/HID control does not create an audio connection."),field("Input endpoint",inputSelect),audioActions,field("Monitor gain (starts at zero)",monitor),field("Rack output endpoint",outputSelect),outActions,audioStatus,el("p",{class:"hw-help"},caps.audioContextSink?"Routing uses this browser's actual AudioContext output support.":"Output selection is unavailable in this browser; choose the output in system sound settings. Independent device clocks and duplex latency remain unqualified."));
  const inputDetails=el("details"),inputSettings=el("pre",{class:"hw-telemetry"},"Open an input, then read its actual browser settings.");
  const inspectInput=button("Read input settings",()=>{
    const settings=audio.inputSettings;
    inputSettings.textContent=JSON.stringify({active:!!audio.captureRecord?.ready,label:settings?audio.inputLabel:null,
      route:settings?(audio.routedExternally?"shared rack":"standalone monitor"):"inactive",
      actual:settings?{...settings,sampleRate:settings.sampleRate??"not reported",channelCount:settings.channelCount??"not reported",echoCancellation:settings.echoCancellation??"not reported",noiseSuppression:settings.noiseSuppression??"not reported",autoGainControl:settings.autoGainControl??"not reported"}:null,
      physicalLatency:"unmeasured"},null,2);
  });
  inputDetails.append(el("summary",{},"Actual input settings"),el("p",{class:"hw-help"},"These are the current capture track's reported settings. Missing settings remain unreported; a browser latency value is not a physical loopback measurement."),inspectInput,inputSettings);audioSide.append(inputDetails);
  const sendDetails=el("details"),sendGain=el("input",{type:"range",min:0,max:0.5,step:0.01,value:0,"aria-label":"Hardware send gain"});
  const sendConnect=button("Connect selected send tap",run(async()=>{await audio.attachSend(getAudioSend?.(),{deviceId:outputSelect.value});sendGain.value="0";notify("Separate hardware send opened at zero gain. Route its capture to a return that does not feed this send tap.");}));sendConnect.disabled=!caps.mediaElementSink||!getAudioSend;
  const sendDisconnect=button("Release hardware send",()=>{audio.detachSend();sendGain.value="0";notify("Hardware send released.");});
  sendGain.addEventListener("input",()=>{try{audio.sendLevel(Number(sendGain.value));}catch(error){sendGain.value="0";notify(error.message);}});
  const sendActions=el("div",{class:"hw-actions"});sendActions.append(sendConnect,sendDisconnect);
  sendDetails.append(el("summary",{},"Separate effect send / return"),el("p",{class:"hw-help"},getAudioSend?"Uses the selected rack send tap and the listed output endpoint. Keep the return outside the send path. Latency compensation requires a measured loopback.":"A rack send tap must be provided by the workstation. This standalone panel cannot create an insert from the master output."),sendActions,field("Send gain (starts at zero)",sendGain));audioSide.append(sendDetails);

  const midi=new HardwareMidiOutput({onChange:data=>{
    if(disposed)return;const name=data.name||data.output?.name;
    notify("MIDI "+data.status+(name?" · "+name:""));
    void Promise.resolve().then(()=>onMidiState({...data,explicitSelection:false})).catch(error=>notify("MIDI rack: "+error.message));
  }}),midiDetails=el("details"),midiSelect=el("select",{"aria-label":"Physical synthesizer MIDI output"});midiSelect.append(option("","Choose an output after allowing MIDI"));
  const midiAllow=button("Allow MIDI outputs",run(async()=>{const ports=await midi.request();midiSelect.replaceChildren(option("","Select output"));for(const port of ports)midiSelect.append(option(port.id,port.name));notify(ports.length?"Select the exact synthesizer MIDI output.":"No MIDI output is currently available.");}));midiAllow.disabled=!caps.midi;
  const midiConnect=button("Use MIDI output",run(async()=>{
    midiConnect.disabled=true;
    try{const selected=await midi.select(midiSelect.value);await onMidiState({...selected,explicitSelection:true});
      if(midi.generation===selected.generation&&midi.output)notify("MIDI output selected. Use the rack's note connections for performance; capture audio separately.");
    }finally{midiConnect.disabled=false;}
  }));
  const testNote=button("Play test C3",run(async()=>{
    const output=midi.output,generation=midi.generation,events=midi.eventGeneration;
    midi.sendNote(48,80,true);await new Promise(resolve=>setTimeout(resolve,250));
    if(midi.output===output&&midi.generation===generation&&midi.eventGeneration===events)midi.sendNote(48,0,false);
  }));
  const midiStop=button("Release MIDI",run(()=>midi.disconnect()));
  const midiActions=el("div",{class:"hw-actions"});midiActions.append(midiAllow,midiConnect,testNote,midiStop);
  const midiTiming=el("details"),midiStatus=el("pre",{class:"hw-telemetry"},"No MIDI timing observations yet.");
  midiTiming.append(el("summary",{},"MIDI timing & ownership"),button("Read MIDI timing",()=>{midiStatus.textContent=JSON.stringify(midi.snapshot(),null,2);}),midiStatus);
  midiDetails.append(el("summary",{},"USBaudio synthesizer / standard MIDI"),el("p",{class:"hw-help"},"For the donor's optional MIDI firmware profiles. Channel 1 notes are sent only to your selected output. Use MIDI output explicitly binds the common rack where available. Firmware identity, device response latency and audible capture remain separate checks."),midiSelect,midiActions,midiTiming);audioSide.append(midiDetails);
  columns.append(controlSide,audioSide);host.append(header,message,columns);
  return {controller,audio,midi,destroy:async()=>{disposed=true;await controller.disconnect();audio.destroy();await midi.destroy();host.replaceChildren();}};
}
