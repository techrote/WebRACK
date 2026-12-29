#!/usr/bin/env python3
"""Build a pinned original-source VST3 x64 fixture and narrow offline PE host.

No PE/DLL is executed on the build host. The native numerical reference alone
executes the already inspected, hash-pinned C fixture via an original driver.
No donor repository is modified. Generated artifacts stay outside Git.
"""
import argparse,hashlib,json,shutil,struct,subprocess,tempfile
from pathlib import Path
from build_x64_smoke import FLAGS,run

HERE=Path(__file__).resolve().parent
PLUGIN_COMMIT='e6e262b3c3b6f2ed23ea7d1e49f29018e6b71a82'
SDK_COMMIT='4f547e8e102b47de4a8b8aaf343c73b700786372'
SOURCE_HASHES={'plugins/vst3/poc_synth_vst3.cpp':'1772fc113c2c903617a93d495ce1faf7d04deefcf0f597d1cb67cad0124bd5ab','plugins/vst2/poc_synth_vst2.c':'c346b14a592ad2e38b6439b8c6b8013b4259fe05d3ca4a1ac113625f25aa7542','include/vst2_abi.h':'666fa76ef7681e922f43a1d4eed00a1a4db77a420599d961cb526c26f540c74e'}
CPP_FLAGS=[*FLAGS,'-std=c++17','-ffp-contract=off','-fshort-wchar','-fno-exceptions','-fno-rtti','-fno-threadsafe-statics','-D_WIN32','-D_WIN64','-D_M_AMD64','-D__MINGW32__','-D__stdcall=','-D__declspec(x)=']
KERNEL=['GetStdHandle','WriteFile','ExitProcess','LoadLibraryA','GetProcAddress','FreeLibrary','CreateFileA','ReadFile','CloseHandle','QueryPerformanceCounter','QueryPerformanceFrequency','GetProcessHeap','HeapAlloc','HeapFree']

def sha(path):return hashlib.sha256(path.read_bytes()).hexdigest()
def fnv(data):
    value=2166136261
    for byte in data:value=((value^byte)*16777619)&0xffffffff
    return value
def verify_repo(path,commit):
    if run(['git','-C',str(path),'rev-parse','HEAD']).strip()!=commit:raise ValueError('Donor checkout is not at the selected commit: '+str(path))
    if run(['git','-C',str(path),'status','--porcelain','--untracked-files=no']).strip():raise ValueError('Tracked donor files are modified: '+str(path))

def import_library(work,name,exports,logs):
    c=work/(name+'.c');obj=work/(name+'.o');definition=work/(name+'.def');library=work/(name+'.a')
    c.write_text(''.join('void '+symbol+'(void){}\n' for symbol in exports)+'int unused_entry(void){return 1;}\n')
    definition.write_text('LIBRARY '+name+'.dll\nEXPORTS\n'+'\n'.join(exports)+'\n')
    logs.append(run(['gcc',*FLAGS,'-fno-builtin','-c',str(c),'-o',str(obj)]))
    logs.append(run(['ld','-mi386pep','--dll','--entry','unused_entry','--no-insert-timestamp','--out-implib',str(library),'-o',str(work/(name+'-never-executed.dll')),str(obj),str(definition)]))
    return library

def main():
    p=argparse.ArgumentParser();p.add_argument('--plugin-source',type=Path,required=True);p.add_argument('--interfaces',type=Path,required=True);p.add_argument('--out',type=Path,required=True);p.add_argument('--negative-reference',action='store_true');a=p.parse_args();a.out.mkdir(parents=True,exist_ok=True)
    verify_repo(a.plugin_source,PLUGIN_COMMIT);verify_repo(a.interfaces,SDK_COMMIT)
    for name,digest in SOURCE_HASHES.items():
        if sha(a.plugin_source/name)!=digest:raise ValueError('Fixture source hash mismatch: '+name)
    logs=[];references=[]
    with tempfile.TemporaryDirectory(prefix='webrack-vst64-build-') as temp:
        work=Path(temp);include=work/'include';include.mkdir();(include/'pluginterfaces').symlink_to(a.interfaces.resolve(),target_is_directory=True)
        kernel=import_library(work,'KERNEL32',KERNEL,logs);math=import_library(work,'msvcrt',['expf','powf'],logs)
        for name,source in [('plugin',a.plugin_source/'plugins/vst3/poc_synth_vst3.cpp'),('support',HERE/'x64_support.cpp'),('host',HERE/'x64_host.cpp')]:
            logs.append(run(['g++',*CPP_FLAGS,'-I'+str(include),'-c',str(source),'-o',str(work/(name+'.o'))]))
        (work/'plugin.def').write_text('LIBRARY PoCSynth64.vst3\nEXPORTS\nGetPluginFactory\nInitDll\nExitDll\n')
        logs.append(run(['ld','-mi386pep','--dll','--entry','DllMain','--enable-reloc-section','--no-insert-timestamp','-o',str(a.out/'PoCSynth64.vst3'),str(work/'plugin.o'),str(work/'support.o'),str(work/'plugin.def'),str(kernel),str(math)]))
        logs.append(run(['ld','-mi386pep','--entry','mainCRTStartup','--subsystem','console','--enable-reloc-section','--no-insert-timestamp','-o',str(a.out/'webrack-host64.exe'),str(work/'host.o'),str(kernel)]))
        native=work/'native-reference'
        logs.append(run(['gcc','-O2','-fno-fast-math','-ffp-contract=off','-I'+str(a.plugin_source/'include'),'-I'+str(a.plugin_source/'plugins/vst2'),str(HERE/'native_reference.c'),'-o',str(native),'-lm']))
        for block in (128,256,512):
            path=a.out/f'webrack-reference-{block}.f32';report=json.loads(run([str(native),str(block),str(path)]));mutation=None;original_sha=sha(path)
            if a.negative_reference and block==256:
                data=bytearray(path.read_bytes());offset=1000*8;value=struct.unpack_from('<f',data,offset)[0];struct.pack_into('<f',data,offset,value+.125);path.write_bytes(data)
                mutation={'purpose':'Deliberate negative oracle: comparator must reject one altered native-reference sample','frame':1000,'channel':0,'added':.125,'originalPcmSha256':original_sha}
            references.append({'file':path.name,'sha256':sha(path),'fnv1a32':fnv(path.read_bytes()),'bytes':path.stat().st_size,'controlledMutation':mutation,**report})
    images=[]
    for name in ('PoCSynth64.vst3','webrack-host64.exe'):
        path=a.out/name;headers=run(['objdump','-p',str(path)])
        if 'pei-x86-64' not in headers:raise ValueError('Expected PE32+ x86-64 image: '+name)
        images.append({'file':name,'bytes':path.stat().st_size,'sha256':sha(path),'peHeaders':headers})
    shutil.copyfile(a.plugin_source/'LICENSE',a.out/'PoCSynth-LICENSE');shutil.copyfile(a.interfaces/'LICENSE.txt',a.out/'VST3-interfaces-LICENSE.txt')
    result={'scope':'Build only: pinned source compiled into x64 PE VST3 plus original offline host; no PE execution performed by builder','pluginSource':'https://github.com/dahlgrenmartin/prometheos-webclap-vstloader','pluginCommit':PLUGIN_COMMIT,'pluginLicense':'GPL-3.0','sdkSource':'https://github.com/steinbergmedia/vst3_pluginterfaces','sdkCommit':SDK_COMMIT,'sdkLicense':'MIT','sourceHashes':SOURCE_HASHES,'hostSourceSha256':sha(HERE/'x64_host.cpp'),'supportSourceSha256':sha(HERE/'x64_support.cpp'),'gcc':run(['g++','--version']).splitlines()[0],'ld':run(['ld','--version']).splitlines()[0],'flags':CPP_FLAGS,'images':images,'nativeReferences':references,'buildMessages':logs,'exportsPCM':True,'negativeOracle':a.negative_reference,'limitation':'Freestanding GCC Microsoft x64 calling convention build; not a general Windows SDK replacement or arbitrary plugin compatibility result'}
    (a.out/'build-receipt.json').write_text(json.dumps(result,indent=2)+'\n');print(json.dumps({k:v for k,v in result.items() if k not in ('images','flags','buildMessages')}),flush=True)

if __name__=='__main__':main()
