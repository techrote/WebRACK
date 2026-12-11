#!/usr/bin/env python3
"""Build a minimal, pinned Wine x86-64 ramdisk without executing donor binaries.

APK compressed-file hashes, RSA control signatures and payload hashes are checked.
Only selected console components and their static PE imports enter the image.
This intentionally incomplete research image is not a qualified Wine distribution.
"""
import argparse, base64, gzip, hashlib, io, json, os, stat, struct, tarfile, urllib.request, zlib
from pathlib import Path, PurePosixPath
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding

HERE=Path(__file__).resolve().parent
ROOT=HERE.parents[1]
WINDOWS='usr/lib/wine/x86_64-windows/'
SEED={'cmd.exe','conhost.exe','wineboot.exe','services.exe','rundll32.exe','explorer.exe','rpcss.exe','winedevice.exe','winemenubuilder.exe','ntdll.dll','kernel32.dll','kernelbase.dll','wow64.dll','wow64cpu.dll','wow64win.dll','apisetschema.dll','winex11.drv'}

def digest(path):
    h=hashlib.sha256()
    with path.open('rb') as f:
        for block in iter(lambda:f.read(1024*1024),b''):h.update(block)
    return h.hexdigest()

def parse_cpio(data):
    entries={};at=0
    while data[at:at+6] in (b'070701',b'070702'):
        f=[int(data[at+6+i*8:at+14+i*8],16) for i in range(13)]
        name=data[at+110:at+110+f[11]-1].decode();start=(at+110+f[11]+3)&~3
        if name=='TRAILER!!!':return entries
        if f[4]>1 and stat.S_IFMT(f[1])!=stat.S_IFDIR:raise ValueError('Unexpected base hardlink: '+name)
        entries[name]=(f[1],data[start:start+f[6]],f[9],f[10]);at=(start+f[6]+3)&~3
    raise ValueError('Truncated newc base image')

def pack_cpio(entries):
    out=bytearray()
    for ino,(name,(mode,data,major,minor)) in enumerate([*sorted(entries.items()),('TRAILER!!!',(0,b'',0,0))],1):
        encoded=name.encode()+b'\0';fields=[ino,mode,0,0,1,0,len(data),0,0,major,minor,len(encoded),0]
        out.extend(b'070701'+''.join(f'{x:08x}' for x in fields).encode()+encoded)
        out.extend(b'\0'*((-len(out))%4));out.extend(data);out.extend(b'\0'*((-len(out))%4))
    return bytes(out)

def gzip_member(data):
    z=zlib.decompressobj(31);raw=z.decompress(data);raw+=z.flush()
    if not z.eof:raise ValueError('APK header exceeds bounded prefix')
    return raw,len(data)-len(z.unused_data)

def verify_apk(path,identity,keys):
    if path.stat().st_size!=identity['bytes'] or digest(path)!=identity['sha256']:raise ValueError('Pinned package identity mismatch: '+path.name)
    with path.open('rb') as f:prefix=f.read(1024*1024)
    signature,first=gzip_member(prefix);control,second=gzip_member(prefix[first:]);payload=first+second
    with tarfile.open(fileobj=io.BytesIO(signature),mode='r:') as t:
        candidates=[m for m in t.getmembers() if m.name.startswith('.SIGN.RSA.')]
        if len(candidates)!=1:raise ValueError('Unsupported APK signature count')
        member=candidates[0];key=member.name.removeprefix('.SIGN.RSA.');signature_bytes=t.extractfile(member).read()
    if key not in keys:raise ValueError('Signature key is absent from pinned Alpine trust store')
    public=serialization.load_pem_public_key(keys[key]);public.verify(signature_bytes,prefix[first:payload],padding.PKCS1v15(),hashes.SHA1())
    with tarfile.open(fileobj=io.BytesIO(control),mode='r:') as t:info=t.extractfile('.PKGINFO').read().decode()
    fields={line.split(' = ',1)[0]:line.split(' = ',1)[1] for line in info.splitlines() if ' = ' in line}
    if (fields['pkgname'],fields['pkgver'],fields['arch'])!=(identity['name'],identity['version'],identity['architecture']):raise ValueError('Package metadata mismatch')
    h=hashlib.sha256()
    with path.open('rb') as f:
        f.seek(payload)
        for block in iter(lambda:f.read(1024*1024),b''):h.update(block)
    if h.hexdigest()!=fields['datahash'] or h.hexdigest()!=identity['dataSha256']:raise ValueError('APK data signature mismatch')
    return payload,{**identity,'verifiedSignatureKey':key,'controlSha1Base64':base64.b64encode(hashlib.sha1(prefix[first:payload]).digest()).decode(),'dataSha256':h.hexdigest()}

def import_names(data):
    if data[:2]!=b'MZ':return set()
    pe=struct.unpack_from('<I',data,60)[0]
    if data[pe:pe+4]!=b'PE\0\0':return set()
    sections=struct.unpack_from('<H',data,pe+6)[0];optional_size=struct.unpack_from('<H',data,pe+20)[0];optional=pe+24
    magic=struct.unpack_from('<H',data,optional)[0]
    if magic not in (0x10b,0x20b):return set()
    rva=struct.unpack_from('<I',data,optional+(112 if magic==0x20b else 96)+8)[0]
    table=[]
    for i in range(sections):
        s=optional+optional_size+i*40;virtual,base,size,offset=struct.unpack_from('<IIII',data,s+8);table.append((base,max(virtual,size),offset))
    def locate(address):
        for base,size,offset in table:
            if base<=address<base+size:return offset+address-base
        return None
    at=locate(rva);names=set()
    if at is None:return names
    for i in range(4096):
        descriptor=struct.unpack_from('<IIIII',data,at+i*20)
        if not any(descriptor):break
        name=locate(descriptor[3])
        if name is not None:names.add(data[name:data.index(b'\0',name)].decode().lower())
    return names

def selected_files(path,payload,predicate):
    with path.open('rb') as source:
        source.seek(payload)
        with gzip.GzipFile(fileobj=source) as stream,tarfile.open(fileobj=stream,mode='r|',ignore_zeros=True) as archive:
            for m in archive:
                name=m.name.removeprefix('./');parts=PurePosixPath(name).parts
                if name.startswith('/') or '..' in parts:raise ValueError('Unsafe package path')
                if not predicate(name) or m.isdir():continue
                if m.isreg():
                    data=archive.extractfile(m).read();checksum=m.pax_headers.get('APK-TOOLS.checksum.SHA1')
                    if checksum and hashlib.sha1(data).hexdigest()!=checksum:raise ValueError('Selected-file checksum mismatch: '+name)
                    yield name,(stat.S_IFREG|m.mode,data,0,0)
                elif m.issym():yield name,(stat.S_IFLNK|0o777,m.linkname.encode(),0,0)
                else:raise ValueError('Unsupported selected member type: '+name)

def add_parents(entries):
    for name in list(entries):
        for p in PurePosixPath(name).parents:
            if str(p)!='.':entries.setdefault(str(p),(stat.S_IFDIR|0o755,b'',0,0))

def main():
    p=argparse.ArgumentParser();p.add_argument('--assets',type=Path,default=ROOT/'optional/qemu-alpine');p.add_argument('--cache',type=Path);p.add_argument('--wine-apk',type=Path);p.add_argument('--download',action='store_true');p.add_argument('--skip-wineboot',action='store_true');p.add_argument('--pe-smoke',type=Path);p.add_argument('--vst-build',type=Path);a=p.parse_args();cache=a.cache or a.assets
    manifest=json.loads((HERE/'qemu-wine-packages.json').read_text());base=a.assets/'load-initramfs.data'
    if digest(base)!=manifest['baseInitramfsSha256']:raise ValueError('Base initramfs differs from selected source')
    entries=parse_cpio(gzip.decompress(base.read_bytes()));keys={Path(name).name:value[1] for name,value in entries.items() if name.startswith('etc/apk/keys/') and name.endswith('.pub')}
    verified=[];wine=None;wanted=set(SEED);imports=set();found=set()
    for identity in manifest['packages']:
        path=a.wine_apk if identity['name']=='wine' and a.wine_apk else cache/Path(identity['url']).name
        if not path.exists():
            if not a.download:raise ValueError('Missing package '+str(path)+'; enable --download')
            path.parent.mkdir(parents=True,exist_ok=True)
            with urllib.request.urlopen(identity['url'],timeout=180) as source,path.open('wb') as target:
                for chunk in iter(lambda:source.read(1024*1024),b''):target.write(chunk)
        payload,receipt=verify_apk(path,identity,keys);verified.append(receipt)
        if identity['name']=='wine':
            wine=(path,payload)
            predicate=lambda name:name.startswith(('usr/lib/wine/x86_64-unix/','usr/share/wine/')) or name in ('usr/bin/wine','usr/bin/wine64','usr/bin/wineserver','usr/bin/wine-preloader','usr/bin/wine64-preloader')
        else:predicate=lambda name:True
        entries.update(selected_files(path,payload,predicate));print('Verified '+identity['name']+' '+identity['version'],flush=True)
    for _ in range(12):
        missing=wanted-found
        if not missing:break
        new=dict(selected_files(*wine,lambda name:name.startswith(WINDOWS) and Path(name).name.lower() in missing))
        if not new:break
        for name,entry in new.items():found.add(Path(name).name.lower());imports.update(import_names(entry[1]))
        entries.update(new);wanted.update(imports)
    init='''#!/bin/sh
/bin/busybox --install -s /bin
mkdir -p /proc /sys /dev /tmp /root /run
mount -t proc proc /proc
mount -t sysfs sys /sys
mount -t devtmpfs dev /dev
export PATH=/usr/bin:/bin HOME=/root WINEPREFIX=/root/.wine WINEARCH=win64 WINEDEBUG=+loaddll,+seh
export WINEDLLOVERRIDES="mscoree,mshtml=d"
echo WR-WINE-PROBE-BEGIN
uname -m
/usr/bin/wine64 --version
echo WR-WINE-VERSION-STATUS=$?
timeout 90 /usr/bin/wine64 /usr/lib/wine/x86_64-windows/cmd.exe /c ver
echo WR-WINE-COMMAND-STATUS=$?
echo WR-WINE-PROBE-END
exec /bin/sh </dev/console >/dev/console 2>&1
'''
    if a.skip_wineboot:
        init=init.replace('export WINEDLLOVERRIDES="mscoree,mshtml=d"','export WINEDLLOVERRIDES="wineboot.exe=d;mscoree,mshtml=d"\nexport WINEBOOTSTRAPMODE=1')
        init=init.replace('timeout 90 /usr/bin/wine64','timeout 20 /usr/bin/wine64')
    smoke_receipt=None;vst_receipt=None
    if a.pe_smoke:
        receipt=json.loads(a.pe_smoke.with_suffix('.receipt.json').read_text())
        if digest(a.pe_smoke)!=receipt['sha256']:raise ValueError('PE smoke build receipt mismatch')
        entries['webrack-smoke.exe']=(stat.S_IFREG|0o755,a.pe_smoke.read_bytes(),0,0)
        smoke_receipt=receipt
        init=init.replace('echo WR-WINE-PROBE-END','timeout 30 /usr/bin/wine64 /webrack-smoke.exe\necho WR-PE-SMOKE-STATUS=$?\necho WR-WINE-PROBE-END')
    if a.vst_build:
        vst_receipt=json.loads((a.vst_build/'build-receipt.json').read_text())
        for item in [*vst_receipt['images'],*vst_receipt['nativeReferences']]:
            name=item['file']
            if Path(name).name!=name:raise ValueError('Unsafe VST artifact name')
            artifact=a.vst_build/name
            if digest(artifact)!=item['sha256'] or artifact.stat().st_size!=item['bytes']:raise ValueError('VST artifact differs from build receipt: '+name)
            entries[name]=(stat.S_IFREG|0o755,artifact.read_bytes(),0,0)
        init=init.replace('echo WR-WINE-PROBE-END','echo WR-X64-VST-WALL-BEGIN\ntimeout 120 /usr/bin/wine64 /webrack-host64.exe >/tmp/webrack-vst-output 2>/tmp/webrack-vst-errors\nwebrack_vst_status=$?\necho WR-X64-VST-WALL-END\ncat /tmp/webrack-vst-output\ncat /tmp/webrack-vst-errors\necho WR-VST-HOST-STATUS=$webrack_vst_status\necho WR-WINE-PROBE-END')
        if vst_receipt.get('exportsPCM'):
            init=init.replace('echo WR-WINE-PROBE-END','''if [ -f /webrack-output.f32 ]; then
 echo 1 >/proc/sys/kernel/printk
 stty -echo
 gzip -c /webrack-output.f32 >/tmp/webrack-output.gz
 base64 /tmp/webrack-output.gz >/tmp/webrack-output.b64
 webrack_bytes=$(wc -c </tmp/webrack-output.b64)
 webrack_chunk=0
 echo WR-X64-PCM-BEGIN
 while [ "$((webrack_chunk * 8192))" -lt "$webrack_bytes" ]; do
  dd if=/tmp/webrack-output.b64 bs=8192 skip="$webrack_chunk" count=1 2>/dev/null
  echo
  echo WR-X64-PCM-CHUNK:$webrack_chunk
  if ! read -r -t 10 webrack_ack; then echo WR-X64-PCM-ERROR=ack-timeout; break; fi
  if [ "$webrack_ack" != "WR-NEXT:$webrack_chunk" ]; then echo WR-X64-PCM-ERROR=bad-ack; break; fi
  webrack_chunk=$((webrack_chunk + 1))
 done
 echo WR-X64-PCM-END
 stty echo
fi
echo WR-WINE-PROBE-END''')
    entries['webrack-wine-init']=(stat.S_IFREG|0o755,init.encode(),0,0);add_parents(entries)
    image=a.assets/'webrack-wine-initramfs.gz';image.write_bytes(gzip.compress(pack_cpio(entries),compresslevel=6,mtime=0))
    result={'scope':'Selected signed Alpine Wine x86-64 components; build receipt alone makes no execution claim','baseInitramfsSha256':manifest['baseInitramfsSha256'],'packages':verified,'initramfsSha256':digest(image),'initramfsBytes':image.stat().st_size,'selectedWindowsModules':sorted(name for name in entries if name.startswith(WINDOWS)),'unresolvedStaticImports':sorted(imports-found),'reconstructedBuilder':True,'winebootDisabled':a.skip_wineboot,'commandTimeoutSeconds':20 if a.skip_wineboot else 90,'smokeBuild':smoke_receipt,'vstBuild':vst_receipt}
    (a.assets/'webrack-wine-receipt.json').write_text(json.dumps(result,indent=2)+'\n');print(json.dumps(result),flush=True)

if __name__=='__main__':main()
