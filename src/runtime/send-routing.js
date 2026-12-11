import {portSpecs} from '../graph.js';

export function validateSendRoutes(project) {
  for (const node of project.nodes) if (node.type === 'audio-send') {
    for (const edge of project.edges) if (edge.to === node.id && edge.kind === 'audio') validateSendTap(project, edge.from);
  }
  return project;
}

/** A captured physical return may never feed the selected physical send. */
export function validateSendTap(project, id) {
  if(id==null)return null;
  const byId=new Map(project.nodes.map(node=>[node.id,node])),source=byId.get(id);
  if(!source||!portSpecs(source,'outputs').some(port=>port.kind==='audio'))throw Error('Choose a device with an audio output for the hardware send');
  const seen=new Set(),pending=[id];
  while(pending.length){
    const next=pending.pop();if(seen.has(next))continue;seen.add(next);
    const node=byId.get(next);
    if(node?.backend==='usb-audio'||node?.backend==='network-dsp'||node?.type==='audio-input')throw Error('This send would include a physical audio return. Choose a source before the return to avoid a feedback loop.');
    for(const edge of project.edges)if(edge.to===next&&edge.kind==='audio')pending.push(edge.from);
  }
  return id;
}
