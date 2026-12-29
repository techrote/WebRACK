#!/usr/bin/env python3
"""Compile original PE32+ smoke code using installed GCC's Microsoft x64 ABI.

GNU ld can link these simple ELF objects into PE. This narrow freestanding
build is not a replacement for a full Windows C++ SDK or proof of general ABI
compatibility. No generated executable or DLL is executed by this script.
"""
import argparse,hashlib,json,subprocess,tempfile
from pathlib import Path
HERE=Path(__file__).resolve().parent
FLAGS=['-O2','-mabi=ms','-maccumulate-outgoing-args','-mno-red-zone','-mcmodel=large','-fno-pie','-fno-stack-protector','-fno-asynchronous-unwind-tables','-fno-ident']

def run(args):
    r=subprocess.run(args,check=True,text=True,capture_output=True)
    return r.stdout+r.stderr

def main():
    p=argparse.ArgumentParser();p.add_argument('--output',type=Path,required=True);a=p.parse_args();a.output.parent.mkdir(parents=True,exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='webrack-pe-build-') as temp:
        work=Path(temp)
        # A never-deployed, never-executed dummy DLL exists only to let GNU ld
        # produce an import library naming the real Windows KERNEL32.dll.
        (work/'imports.c').write_text('void GetStdHandle(void){}\nvoid WriteFile(void){}\nvoid ExitProcess(void){}\nint stub(void){return 1;}\n')
        (work/'kernel32.def').write_text('LIBRARY KERNEL32.dll\nEXPORTS\nGetStdHandle\nWriteFile\nExitProcess\n')
        log=[]
        log.append(run(['gcc',*FLAGS,'-c',str(work/'imports.c'),'-o',str(work/'imports.o')]))
        log.append(run(['ld','-mi386pep','--dll','--entry','stub','--out-implib',str(work/'kernel32.a'),'-o',str(work/'unused.dll'),str(work/'imports.o'),str(work/'kernel32.def')]))
        log.append(run(['gcc',*FLAGS,'-c',str(HERE/'x64-smoke.c'),'-o',str(work/'smoke.o')]))
        log.append(run(['ld','-mi386pep','--entry','mainCRTStartup','--subsystem','console','--enable-reloc-section','--no-insert-timestamp','-o',str(a.output),str(work/'smoke.o'),str(work/'kernel32.a')]))
        headers=run(['objdump','-p',str(a.output)])
        if 'pei-x86-64' not in headers or 'KERNEL32.dll' not in headers:raise ValueError('Generated image is not the intended imported PE32+ executable')
        data=a.output.read_bytes();receipt={'scope':'Windows x64 kernel32 console smoke; build only, no execution or VST qualification','architecture':'x86-64','bytes':len(data),'sha256':hashlib.sha256(data).hexdigest(),'sourceSha256':hashlib.sha256((HERE/'x64-smoke.c').read_bytes()).hexdigest(),'gcc':run(['gcc','--version']).splitlines()[0],'ld':run(['ld','--version']).splitlines()[0],'flags':FLAGS,'buildMessages':log,'peHeaders':headers}
        a.output.with_suffix('.receipt.json').write_text(json.dumps(receipt,indent=2)+'\n');print(json.dumps({k:v for k,v in receipt.items() if k!='peHeaders'}))

if __name__=='__main__':main()
