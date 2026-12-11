/* Original, deliberately narrow offline VST3 host for the pinned PoCSynth.
 * Compile against the exact MIT pluginterfaces revision recorded by the builder.
 * No arbitrary discovery, editor execution, GUI, audio driver or network access.
 * Only execute the resulting PE inside the browser's isolated x64 guest.
 */
#include "pluginterfaces/base/ipluginbase.h"
#include "pluginterfaces/base/ibstream.h"
#include "pluginterfaces/vst/ivstaudioprocessor.h"
#include "pluginterfaces/vst/ivsteditcontroller.h"
#include "pluginterfaces/vst/ivstevents.h"
using namespace Steinberg;
using namespace Steinberg::Vst;
using Handle=void *;
extern "C" Handle GetStdHandle(unsigned int);
extern "C" int WriteFile(Handle,const void *,unsigned int,unsigned int *,void *);
extern "C" void ExitProcess(unsigned int) __attribute__((noreturn));
extern "C" Handle LoadLibraryA(const char *);
extern "C" void *GetProcAddress(Handle,const char *);
extern "C" int FreeLibrary(Handle);
extern "C" Handle CreateFileA(const char *,unsigned int,unsigned int,void *,unsigned int,unsigned int,Handle);
extern "C" int ReadFile(Handle,void *,unsigned int,unsigned int *,void *);
extern "C" int CloseHandle(Handle);
extern "C" int QueryPerformanceCounter(long long *);
extern "C" int QueryPerformanceFrequency(long long *);

static void text(const char *s){unsigned int n=0,written=0;while(s[n])n++;if(!WriteFile(GetStdHandle((unsigned int)-11),s,n,&written,nullptr)||written!=n)ExitProcess(90);}
static void number(unsigned long long value){char b[24];int n=0;do{b[n++]=char('0'+value%10);value/=10;}while(value);char out[24];for(int i=0;i<n;i++)out[i]=b[n-i-1];out[n]=0;text(out);}
static bool same(const TUID a,const TUID b){for(int i=0;i<16;i++)if(a[i]!=b[i])return false;return true;}
static void require(bool condition,unsigned int code){if(!condition){text("WR-X64-HOST-ERROR=");number(code);text("\n");ExitProcess(code);}}

class Notes final:public IEventList{
public:
    Event entries[16]{};int32 count=0;
    tresult PLUGIN_API queryInterface(const TUID id,void **out) override{if(same(id,FUnknown_iid)||same(id,IEventList_iid)){*out=this;return kResultOk;}*out=nullptr;return kNoInterface;}
    uint32 PLUGIN_API addRef()override{return 1;}uint32 PLUGIN_API release()override{return 1;}
    int32 PLUGIN_API getEventCount()override{return count;}
    tresult PLUGIN_API getEvent(int32 i,Event &event)override{if(i<0||i>=count)return kInvalidArgument;event=entries[i];return kResultOk;}
    tresult PLUGIN_API addEvent(Event &event)override{if(count==16)return kResultFalse;entries[count++]=event;return kResultOk;}
};
class State final:public IBStream{
public:
    unsigned char data[256]{};int32 length=0,position=0;
    tresult PLUGIN_API queryInterface(const TUID id,void **out)override{if(same(id,FUnknown_iid)||same(id,IBStream_iid)){*out=this;return kResultOk;}*out=nullptr;return kNoInterface;}
    uint32 PLUGIN_API addRef()override{return 1;}uint32 PLUGIN_API release()override{return 1;}
    tresult PLUGIN_API read(void *buffer,int32 bytes,int32 *actual)override{if(bytes<0)return kInvalidArgument;int32 n=bytes;if(n>length-position)n=length-position;for(int32 i=0;i<n;i++)((unsigned char*)buffer)[i]=data[position++];if(actual)*actual=n;return n==bytes?kResultOk:kResultFalse;}
    tresult PLUGIN_API write(void *buffer,int32 bytes,int32 *actual)override{if(bytes<0||bytes>256-position)return kInvalidArgument;for(int32 i=0;i<bytes;i++)data[position++]=((unsigned char*)buffer)[i];if(position>length)length=position;if(actual)*actual=bytes;return kResultOk;}
    tresult PLUGIN_API seek(int64 offset,int32 mode,int64 *result)override{int64 next=offset+(mode==kIBSeekCur?position:mode==kIBSeekEnd?length:0);if(next<0||next>length)return kInvalidArgument;position=(int32)next;if(result)*result=position;return kResultOk;}
    tresult PLUGIN_API tell(int64 *result)override{if(!result)return kInvalidArgument;*result=position;return kResultOk;}
};
struct Note {int frame,pitch;bool on;};
static const Note sequence[]={{37,60,true},{5003,64,true},{11017,67,true},{32021,60,false},{33333,64,false},{35039,67,false},{48037,72,true},{65013,72,false}};
static float left[512],right[512],reference[1024],exported[1024];

static bool render(IPluginFactory *factory,int B){
    PClassInfo info{};require(factory->getClassInfo(0,&info)==kResultOk,10);
    IComponent *component=nullptr;IAudioProcessor *processor=nullptr;IEditController *controller=nullptr;
    require(factory->createInstance(info.cid,IComponent_iid,(void**)&component)==kResultOk&&component,11);
    require(component->initialize(nullptr)==kResultOk,12);
    require(component->queryInterface(IAudioProcessor_iid,(void**)&processor)==kResultOk&&processor,13);
    require(component->queryInterface(IEditController_iid,(void**)&controller)==kResultOk&&controller,14);
    require(controller->getParameterCount()==3,15);
    SpeakerArrangement stereo=SpeakerArr::kStereo;
    require(processor->setBusArrangements(nullptr,0,&stereo,1)==kResultOk,16);
    require(processor->canProcessSampleSize(kSample32)==kResultTrue,17);
    ProcessSetup setup{kOffline,kSample32,B,48000.0};require(processor->setupProcessing(setup)==kResultOk,18);
    require(component->activateBus(kAudio,kOutput,0,true)==kResultOk&&component->activateBus(kEvent,kInput,0,true)==kResultOk,19);
    State state;require(component->getState(&state)==kResultOk,20);
    const double original=controller->getParamNormalized(0);require(controller->setParamNormalized(0,.25)==kResultOk,21);
    require(component->setState(&state)==kResultOk,22);const double afterOpaque=controller->getParamNormalized(0);
    require(controller->setParamNormalized(0,original)==kResultOk,23);
    require(component->setActive(true)==kResultOk&&processor->setProcessing(true)==kResultOk,24);
    const char *referencePath=B==128?"Z:\\webrack-reference-128.f32":B==256?"Z:\\webrack-reference-256.f32":"Z:\\webrack-reference-512.f32";
    Handle file=CreateFileA(referencePath,0x80000000,1,nullptr,3,0,nullptr);require(file!=(Handle)-1,25);
    Handle capture=B==256?CreateFileA("Z:\\webrack-output.f32",0x40000000,0,nullptr,2,0,nullptr):nullptr;
    require(B!=256||capture!=(Handle)-1,28);
    float *channels[]={left,right};AudioBusBuffers bus{};bus.numChannels=2;bus.channelBuffers32=channels;
    Notes notes;ProcessData data{};data.processMode=kOffline;data.symbolicSampleSize=kSample32;data.numOutputs=1;data.outputs=&bus;data.inputEvents=&notes;
    long long begin=0,end=0,frequency=0,processingTicks=0;QueryPerformanceFrequency(&frequency);QueryPerformanceCounter(&begin);
    double maxError=0,peak=0;unsigned int nonfinite=0,compared=0;uint32 fingerprint=2166136261u;
    for(int frame=0;frame<96000;frame+=B){
        notes.count=0;
        for(const Note &note:sequence)if(note.frame>=frame&&note.frame<frame+B){
            Event event{};event.busIndex=0;event.sampleOffset=note.frame-frame;event.type=note.on?Event::kNoteOnEvent:Event::kNoteOffEvent;
            if(note.on){event.noteOn.pitch=note.pitch;event.noteOn.velocity=90/127.0f;event.noteOn.noteId=-1;}
            else{event.noteOff.pitch=note.pitch;event.noteOff.noteId=-1;}
            notes.addEvent(event);
        }
        data.numSamples=B;long long processStart=0,processEnd=0;QueryPerformanceCounter(&processStart);
        require(processor->process(data)==kResultOk,26);QueryPerformanceCounter(&processEnd);processingTicks+=processEnd-processStart;
        const int count=frame+B>96000?96000-frame:B;unsigned int got=0;require(ReadFile(file,reference,count*8,&got,nullptr)&&got==(unsigned int)count*8,27);
        for(int i=0;i<count;i++)for(int channel=0;channel<2;channel++){
            const float value=channels[channel][i];union {float f;uint32 bits;} bits;bits.f=value;
            if((bits.bits&0x7f800000u)==0x7f800000u)nonfinite++;
            double absolute=value<0?-double(value):double(value);if(absolute>peak)peak=absolute;
            double error=double(value)-reference[i*2+channel];if(error<0)error=-error;if(error>maxError)maxError=error;
            for(int byte=0;byte<4;byte++){fingerprint^=(bits.bits>>(byte*8))&255;fingerprint*=16777619u;}compared++;
            exported[i*2+channel]=value;
        }
        if(capture){unsigned int written=0;require(WriteFile(capture,exported,count*8,&written,nullptr)&&written==(unsigned int)count*8,29);}
    }
    QueryPerformanceCounter(&end);CloseHandle(file);if(capture)CloseHandle(capture);processor->setProcessing(false);component->setActive(false);
    const bool pass=nonfinite==0&&peak>.01&&maxError<=1e-6&&compared==192000&&controller->getParamNormalized(0)==original;
    text("WR-X64-VST-CASE {\"blockFrames\":");number(B);text(",\"sampleRate\":48000,\"frames\":96000,\"comparedSamples\":");number(compared);
    text(",\"nonfinite\":");number(nonfinite);text(",\"peakNano\":");number((unsigned long long)(peak*1e9+.5));
    text(",\"maxAbsErrorPico\":");number((unsigned long long)(maxError*1e12+.5));text(",\"tolerancePico\":1000000,\"fnv1a32\":");number(fingerprint);
    text(",\"guestElapsedMicrosIncludingFileIO\":");number(frequency>0?(unsigned long long)((end-begin)*1000000/frequency):0);
    text(",\"guestProcessMicros\":");number(frequency>0?(unsigned long long)(processingTicks*1000000/frequency):0);
    text(",\"opaqueBytes\":");number(state.length);text(",\"gainAfterOpaqueMilli\":");number((unsigned long long)(afterOpaque*1000+.5));
    text(",\"gainAfterExplicitMilli\":");number((unsigned long long)(controller->getParamNormalized(0)*1000+.5));text(",\"controllerParameters\":3,\"passed\":");text(pass?"true":"false");text("}\n");
    controller->release();processor->release();component->terminate();component->release();return pass;
}

extern "C" void mainCRTStartup(){
    Handle module=LoadLibraryA("Z:\\PoCSynth64.vst3");require(module!=nullptr,2);
    auto getFactory=(IPluginFactory *(*)())GetProcAddress(module,"GetPluginFactory");require(getFactory!=nullptr,3);
    auto init=(bool(*)())GetProcAddress(module,"InitDll");require(!init||init(),4);
    IPluginFactory *factory=getFactory();require(factory&&factory->countClasses()==1,5);
    text("WR-X64-VST-HOST-BEGIN\n");bool pass=true;const int blocks[]={128,256,512};for(int B:blocks)if(!render(factory,B))pass=false;
    factory->release();auto finish=(bool(*)())GetProcAddress(module,"ExitDll");if(finish)finish();FreeLibrary(module);
    text("WR-X64-VST-HOST-END\n");ExitProcess(pass?0:30);
}
