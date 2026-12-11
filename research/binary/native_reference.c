/* Original test driver. It compiles an inspected, pinned upstream test-plugin
 * source into this process; it never dlopens an arbitrary Windows binary.
 * See native_reference.py for source verification and provenance. */
#include <stdio.h>
#include <stdlib.h>
#include <stdint.h>
#include <time.h>
#include "poc_synth_vst2.c"
static intptr_t callback(AEffect *effect,int32_t opcode,int32_t index,intptr_t value,void *ptr,float opt){
 (void)effect;(void)index;(void)value;(void)ptr;(void)opt;
 return opcode==audioMasterVersion?2400:0;
}
typedef struct {int frame,status,note,velocity;} Note;
static const Note notes[]={
 {37,0x90,60,90},{5003,0x90,64,90},{11017,0x90,67,90},
 {32021,0x80,60,0},{33333,0x80,64,0},{35039,0x80,67,0},
 {48037,0x90,72,90},{65013,0x80,72,0}
};
int main(int argc,char **argv){
 const int frames=96000,B=argc>1?atoi(argv[1]):256;const char *path=argc>2?argv[2]:"native.f32";
 if(B!=128&&B!=256&&B!=512)return 2;
 AEffect *p=VSTPluginMain(callback);if(!p)return 3;
 p->dispatcher(p,effSetSampleRate,0,0,NULL,48000.f);p->dispatcher(p,effSetBlockSize,0,B,NULL,0);
 float left[512],right[512],*out[]={left,right};
 FILE *f=fopen(path,"wb");if(!f)return 4;
 clock_t start=clock();
 for(int offset=0;offset<frames;offset+=B){
  struct {int32_t numEvents;intptr_t reserved;VstEvent *events[16];} list={0};VstMidiEvent midi[16]={0};
  for(unsigned i=0;i<sizeof(notes)/sizeof(notes[0]);i++)if(notes[i].frame>=offset&&notes[i].frame<offset+B){
   const int n=list.numEvents++;midi[n].type=kVstMidiType;midi[n].byteSize=sizeof(VstMidiEvent);midi[n].deltaFrames=notes[i].frame-offset;
   midi[n].midiData[0]=notes[i].status;midi[n].midiData[1]=notes[i].note;midi[n].midiData[2]=notes[i].velocity;list.events[n]=(VstEvent*)&midi[n];
  }
  p->dispatcher(p,effProcessEvents,0,0,&list,0);p->processReplacing(p,NULL,out,B);
  for(int i=0;i<B&&offset+i<frames;i++){fwrite(&left[i],4,1,f);fwrite(&right[i],4,1,f);}
 }
 const double ms=(double)(clock()-start)*1000/CLOCKS_PER_SEC;
 fclose(f);p->dispatcher(p,effClose,0,0,NULL,0);
 printf("{\"frames\":%d,\"sampleRate\":48000,\"blockFrames\":%d,\"cpuMsIncludingFileWrite\":%.6f,\"authority\":\"same plugin C source compiled for native Linux, not the Windows DLL\"}\n",frames,B,ms);
 return 0;
}
