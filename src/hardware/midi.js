/** Explicitly selected standard MIDI output; compatible with donor MIDI profiles.
 * Web MIDI cannot authenticate board/firmware identity. No SysEx is requested.
 */
export class HardwareMidiOutput {
  constructor({navigator=globalThis.navigator,onChange=()=>{}}={}){this.navigator=navigator;this.onChange=onChange;this.access=null;this.output=null;this.notes=new Set();this.generation=0;this.handleState=()=>{if(this.output?.state==="disconnected"){this.generation++;this.output=null;this.notes.clear();this.onChange({status:"disconnected"});}};}
  async request(){
    if(!this.navigator?.requestMIDIAccess)throw Error("Web MIDI unavailable in this browser");
    const generation=this.generation,access=await this.navigator.requestMIDIAccess({sysex:false});
    if(generation!==this.generation)throw Error("MIDI access request cancelled");
    this.access?.removeEventListener("statechange",this.handleState);this.access=access;this.access.addEventListener("statechange",this.handleState);return this.outputs();
  }
  outputs(){return this.access?[...this.access.outputs.values()].map(o=>({id:o.id,name:o.name||"Unnamed MIDI output",manufacturer:o.manufacturer||"",state:o.state})):[];}
  async select(id){
    if(!this.access)throw Error("Allow MIDI access first");
    const output=this.access.outputs.get(id);if(!output||output.state!=="connected")throw Error("MIDI output not connected");
    const generation=this.generation+1;await this.disconnect();if(generation!==this.generation)throw Error("MIDI selection cancelled");
    await output.open();if(generation!==this.generation){try{await output.close();}catch{}throw Error("MIDI selection cancelled");}
    this.output=output;this.onChange({status:"connected-unqualified",name:output.name,firmwareIdentity:"not authenticated by Web MIDI"});
  }
  sendNote(note,velocity=100,on=true){
    if(!this.output||this.output.state!=="connected")throw Error("Select a connected MIDI output");
    if(!Number.isInteger(note)||note<0||note>127||!Number.isInteger(velocity)||velocity<0||velocity>127)throw Error("Invalid note event");
    // MIDI channel 1 matches support/synth-uac2/control.c; no timestamp accuracy claim.
    this.output.send([on&&velocity?0x90:0x80,note,on?velocity:0]);
    if(on&&velocity)this.notes.add(note);else this.notes.delete(note);
  }
  setPreset(preset){if(!this.output)throw Error("Select a MIDI output");if(!Number.isInteger(preset)||preset<0||preset>127)throw Error("Invalid preset");this.output.send([0xc0,preset]);}
  async disconnect(){
    this.generation++;
    const output=this.output;this.output=null;
    if(output){for(const note of this.notes){try{output.send([0x80,note,0]);}catch{}}try{await output.close();}catch{}}
    this.notes.clear();
  }
  async destroy(){await this.disconnect();this.access?.removeEventListener("statechange",this.handleState);this.access=null;}
}
