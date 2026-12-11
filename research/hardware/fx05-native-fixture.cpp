// Original WebRACK comparison harness. The donor header is read from a separately
// authenticated checkout; no firmware or donor repository is modified.
#include "dsp.hpp"
#include <cstring>
#include <fstream>
#include <iostream>
#include <stdexcept>
#include <vector>

static uint32_t u32(std::istream& in) {
    unsigned char b[4]{};in.read(reinterpret_cast<char*>(b),4);
    if(!in)throw std::runtime_error("Truncated fixture");
    return uint32_t(b[0])|(uint32_t(b[1])<<8)|(uint32_t(b[2])<<16)|(uint32_t(b[3])<<24);
}
static float f32(std::istream& in) {const uint32_t bits=u32(in);float value;std::memcpy(&value,&bits,4);return value;}
struct Action {uint32_t frame,kind;std::array<float,9> values;};
static void apply(fx05::Engine& engine,const Action& a) {
    if(a.kind==1)engine.set_preset(static_cast<unsigned>(a.values[0]));
    else if(a.kind==2){
        fx05::Params p{};p.left_ms=a.values[0];p.right_ms=a.values[1];p.feedback=a.values[2];
        p.cross_feedback=a.values[3];p.wet=a.values[4];p.damping=a.values[5];
        p.input_gain=a.values[6];p.output_gain=a.values[7];
        p.interpolation=a.values[8]==1?fx05::Interpolation::nearest:fx05::Interpolation::linear;engine.set_params(p);
    }else if(a.kind==3)engine.set_bypass(a.values[0]!=0);
    else if(a.kind==4)engine.reset();
    else throw std::runtime_error("Unknown fixture action");
}
int main(int argc,char** argv) {
    try{
        if(argc!=3)throw std::runtime_error("Usage: fx05-native input.fixture output.pcm16");
        std::ifstream in(argv[1],std::ios::binary);char magic[8]{};in.read(magic,8);
        if(std::memcmp(magic,"WRFX05A1",8)!=0)throw std::runtime_error("Invalid fixture format");
        const uint32_t frames=u32(in),count=u32(in),block=u32(in),format=u32(in);
        if(frames>5760000||count>128||block<1||block>4096||format>1)throw std::runtime_error("Fixture bounds exceeded");
        std::vector<Action> actions;actions.reserve(count);
        for(uint32_t i=0;i<count;i++){
            Action a{};a.frame=u32(in);a.kind=u32(in);for(float& value:a.values)value=f32(in);
            if(a.frame>frames||(!actions.empty()&&a.frame<actions.back().frame))throw std::runtime_error("Unordered fixture actions");
            actions.push_back(a);
        }
        std::vector<int16_t> input(frames*2),output(frames*2);
        if(format==0){
            for(auto& sample:input){unsigned char b[2]{};in.read(reinterpret_cast<char*>(b),2);sample=static_cast<int16_t>(uint16_t(b[0])|(uint16_t(b[1])<<8));}
        }else for(auto& sample:input)sample=fx05::pcm16(f32(in));
        if(!in)throw std::runtime_error("Truncated fixture input");
        fx05::Engine engine;std::size_t action=0,position=0;
        while(position<frames){
            while(action<actions.size()&&actions[action].frame==position)apply(engine,actions[action++]);
            const std::size_t next=action<actions.size()?actions[action].frame:frames;
            const std::size_t size=std::min<std::size_t>(block,std::min<std::size_t>(frames-position,next-position));
            if(size==0)throw std::runtime_error("Fixture failed to advance");
            engine.process(input.data()+position*2,output.data()+position*2,size);position+=size;
        }
        while(action<actions.size()&&actions[action].frame==frames)apply(engine,actions[action++]);
        std::ofstream out(argv[2],std::ios::binary);
        for(const int16_t sample:output){const uint16_t bits=static_cast<uint16_t>(sample);const char b[2]={static_cast<char>(bits&255),static_cast<char>(bits>>8)};out.write(b,2);}
        if(!out)throw std::runtime_error("Could not write native output");
        std::cout<<"{\"maximumState\":"<<engine.maximum_state()<<",\"subnormalState\":"<<(engine.has_subnormal_state()?"true":"false")<<",\"frames\":"<<frames<<"}\n";
    }catch(const std::exception& error){std::cerr<<error.what()<<'\n';return 1;}
}
