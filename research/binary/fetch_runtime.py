#!/usr/bin/env python3
"""Opt-in installer for the exact, separately licensed 32-bit VST experiment.
Downloads upstream release assets only; never installs software or executes DLLs.
Python 3.10+; no third-party Python dependencies.
"""
from __future__ import annotations
import argparse, hashlib, json, os, shutil, tarfile, tempfile, urllib.request
from pathlib import Path, PurePosixPath

COMMIT='e6e262b3c3b6f2ed23ea7d1e49f29018e6b71a82'
ARCHIVE_SHA256='f8f3646c62c9ae4ca34b2ffcb0d05055f3d22325aced37955d4713f47d52aed4'
ARCHIVE_BYTES=157490610
URL='https://github.com/dahlgrenmartin/prometheos-webclap-vstloader/releases/download/v.0.1.0/vstloader-runtime.tar.gz'
SOURCE='https://raw.githubusercontent.com/dahlgrenmartin/prometheos-webclap-vstloader/'+COMMIT+'/'
ROOT=Path(__file__).resolve().parents[2]

def download(url,path,expected,max_bytes):
    h=hashlib.sha256();size=0
    with urllib.request.urlopen(urllib.request.Request(url,headers={'User-Agent':'WebRACK-pinned-evaluator/1'}),timeout=90) as response,path.open('wb') as output:
        while True:
            chunk=response.read(1024*1024)
            if not chunk:break
            size+=len(chunk)
            if size>max_bytes:raise ValueError('Download exceeded expected size limit')
            h.update(chunk);output.write(chunk)
    if h.hexdigest()!=expected:raise ValueError('SHA-256 mismatch for '+url)
    return size

def install(target,archive=None,experiment_pages=True):
    target=target.resolve()
    if target.exists():
        receipt=target/'webrack-receipt.json'
        if receipt.exists() and json.loads(receipt.read_text()).get('archiveSha256')==ARCHIVE_SHA256:
            print('The selected runtime is already installed:',target);return
        raise ValueError('Destination already exists without the selected receipt; choose a fresh --target')
    target.parent.mkdir(parents=True,exist_ok=True)
    # Temporary files stay on the selected filesystem; extraction publishes atomically.
    with tempfile.TemporaryDirectory(prefix='webrack-vst-',dir=target.parent) as temp:
        temp=Path(temp);bundle=Path(archive) if archive else temp/'runtime.tar.gz'
        if not archive:
            print('Downloading 157,490,610 bytes from the pinned upstream release…',flush=True)
            download(URL,bundle,ARCHIVE_SHA256,ARCHIVE_BYTES)
        elif hashlib.sha256(bundle.read_bytes()).hexdigest()!=ARCHIVE_SHA256:
            raise ValueError('Local archive SHA-256 differs from the pinned release')
        extracted=temp/'extracted';extracted.mkdir()
        with tarfile.open(bundle,'r:gz') as tar:
            total=0
            for item in tar.getmembers():
                parts=PurePosixPath(item.name).parts
                if not parts or parts[0]!='vstloader' or '..' in parts or item.name.startswith('/') or not(item.isfile() or item.isdir()):
                    raise ValueError('Unsafe or unexpected archive member: '+item.name)
                total+=item.size
                if total>220*1024*1024:raise ValueError('Extracted runtime exceeds budget')
                dest=extracted.joinpath(*parts)
                if item.isdir():dest.mkdir(parents=True,exist_ok=True)
                else:
                    dest.parent.mkdir(parents=True,exist_ok=True)
                    with tar.extractfile(item) as src,dest.open('wb') as dst:shutil.copyfileobj(src,dst)
        runtime=extracted/'vstloader'
        pages={}
        if experiment_pages:
            manifest=json.loads((Path(__file__).with_name('upstream-pages.json')).read_text())
            for name,digest in manifest.items():
                dest=runtime/Path(name).name
                download(SOURCE+name,dest,digest,1024*1024);pages[name]=digest
            (runtime/'plugins.json').write_text(json.dumps([
                {'file':'PoCSynth.dll','label':'PoC Synth','format':'vst2'},
                {'file':'PoCSynth.vst3','label':'PoC Synth VST3','format':'vst3'},
                {'file':'PoCInvert.dll','label':'PoC Invert','format':'vst2'},
                {'file':'Dexed.dll','label':'Dexed 0.9.3','format':'vst2'}],indent=2)+'\n')
        receipt={'commit':COMMIT,'archiveUrl':URL,'archiveSha256':ARCHIVE_SHA256,'archiveBytes':ARCHIVE_BYTES,
          'upstreamPages':pages,'architectures':['x86-32'],'licenses':'See SOURCES.md and LICENSE in this directory',
          'redistribution':'Downloaded from original release; runtime files are not included in WebRACK source'}
        (runtime/'webrack-receipt.json').write_text(json.dumps(receipt,indent=2)+'\n')
        runtime.rename(target)
    print('Ready:',target)
    print('Start WebRACK with cross-origin isolation and open /research/binary/.')

if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--target',type=Path,default=ROOT/'optional'/'vstloader')
    parser.add_argument('--archive',type=Path,help='Use an already downloaded, hash-matching upstream archive')
    parser.add_argument('--without-upstream-pages',action='store_true')
    args=parser.parse_args()
    try:install(args.target,args.archive,not args.without_upstream_pages)
    except Exception as error:raise SystemExit('Runtime installation failed: '+str(error))
