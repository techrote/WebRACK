import {binaryCapabilities,BINARY_CANDIDATE} from './binary.js';
/** A truthful entry point into the separately started optional experiment. */
export function mountBinaryPanel(container){
  const caps=binaryCapabilities(),title=document.createElement('h3'),summary=document.createElement('p'),state=document.createElement('p'),link=document.createElement('a');
  title.textContent='Legacy VST / experimental 32-bit';
  summary.textContent='A real Windows VST3 fixture has rendered through Wine and Boxedwine inside Chromium. The optional emulator is tested separately from this rack; modern 64-bit VST compatibility is unqualified.';
  state.textContent=caps.available?'Browser ready. Checking optional runtime…':'Unavailable here: '+caps.missing.join('; ');
  link.textContent='Open the playable Binary Lab';link.href=new URL('../../research/binary/index.html',import.meta.url).href;link.target='_blank';link.rel='noopener';
  container.replaceChildren(title,summary,state,link);
  fetch(new URL('../../optional/vstloader/webrack-receipt.json',import.meta.url),{cache:'no-store'}).then(async r=>{
    if(!r.ok)throw Error('missing');const receipt=await r.json();
    state.textContent=receipt.archiveSha256===BINARY_CANDIDATE.runtimeSha256?'Pinned runtime installed. Start it explicitly in Binary Lab.':'Runtime identity differs from this evaluator.';
  }).catch(()=>{state.textContent='Optional runtime not installed. Run research/binary/000INSTALL-VST-RUNTIME.bat once (about 158 MB). The browser-native rack remains available.';});
  return ()=>container.replaceChildren();
}
