import {defaultProject,makeNode,cable,validateProject} from './graph.js';
export const FACTORY_NAMES = ['copper','glass','acid','relay'];

export function factoryProject(kind) {
  const project = defaultProject(), get = id => project.nodes.find(n => n.id === id);
  if (kind === 'glass') {
    project.name = 'Glass observatory'; project.tempo = 86;
    get('s1').params = {...get('s1').params, wave: 1, attack: .04, decay: .6, release: .5, detune: 4, level: .21};
    get('f1').params.cutoff = 3900; get('f1').params.q = .6;
    get('seq').pattern = [48, null, 60, null, 55, null, 63, null, 46, null, 58, null, 53, null, 62, null];
    get('fm1').params = {...get('fm1').params, ratio: 3.5, index: 1.7, decay: 1.4, level: .16};
    get('fm1').pattern = [[60, 67, 72], null, null, null, null, null, null, null, [58, 65, 70], null, null, null, null, null, null, null];
    get('r1').params = {size: .9, damping: .4, mix: .45}; get('d1').params = {time: .349, feedback: .48, mix: .32}; get('mod1').params = {rate: .08, depth: .16};
    const chorus = makeNode('ch1', 'chorus'); chorus.position = {x: 1040, y: 200}; project.nodes.splice(6, 0, chorus); project.edges = project.edges.filter(e => !(e.from === 'r1' && e.to === 'mix')); project.edges.push(cable('r1', 'ch1'), cable('ch1', 'mix'));
  } else if (kind === 'acid') {
    project.name = 'Voltage garden'; project.tempo = 128; get('s1').params = {...get('s1').params, wave: 3, decay: .11, release: .06, detune: 0, level: .23};
    get('seq').pattern = [36, 36, null, 48, 39, null, 43, 46, 36, null, 48, 43, 39, 46, 43, null];
    get('seq').params.gate = .45; get('f1').params = {cutoff: 800, q: 4.2}; get('mod1').params = {rate: .53, depth: .2};
    get('d1').params = {time: .234, feedback: .44, mix: .28}; get('fm1').params.level = .08; get('fm1').params.index = 5;
    get('fm1').pattern = [null, null, 72, null, null, null, 79, null, null, null, 75, null, null, null, 70, null];
    const drive = makeNode('drv1', 'drive'); drive.params = {amount: .35, mix: .6}; drive.position = {x: 1040, y: 200}; project.nodes.splice(3, 0, drive); project.edges = project.edges.filter(e => !(e.from === 'f1' && e.to === 'd1')); project.edges.push(cable('f1', 'drv1'), cable('drv1', 'd1'));
    project.automation = [{id: 'cutoff_motion', nodeId: 'f1', param: 'cutoff', enabled: true, values: [400, 500, 650, 1300, 600, 800, 1800, 2600, 400, 500, 1400, 1000, 1800, 2600, 3200, 750]}];
  }
  if (kind === 'relay') {
    project.name = 'The relay room'; project.tempo = 104;
    get('seq').pattern = [36,null,43,48,36,null,46,null,39,null,43,51,34,null,41,null];
    Object.assign(get('s1').params, {level:.25,wave:2,decay:.18,release:.11,detune:4});
    Object.assign(get('f1').params, {cutoff:1600,q:1.3});
    Object.assign(get('fm1').params, {ratio:3.5,index:1.6,decay:.8,level:.11});
    get('fm1').pattern = [[60,67,72],null,null,null,null,null,null,null,[58,65,70],null,null,null,null,null,null,null];
    const relay = makeNode('relay','fx05'); relay.position = {...get('d1').position};
    Object.assign(relay.params,{left_ms:288,right_ms:433,feedback:.52,wet:.3});
    project.nodes[project.nodes.indexOf(get('d1'))] = relay;
    project.edges = project.edges.filter(e => e.from !== 'd1' && e.to !== 'd1'); project.edges.push(cable('f1','relay'),cable('relay','mix'));
    const low = makeNode('pulse_low','fm'), high = makeNode('pulse_high','fm');
    Object.assign(low.params,{level:.2,ratio:.5,index:4.4,decay:.09});
    Object.assign(high.params,{level:.035,ratio:7,index:9,decay:.035});
    low.position={x:60,y:550};high.position={x:360,y:550};
    low.pattern=Array.from({length:16},(_,i)=>[0,4,8,12,14].includes(i)?36:null);
    high.pattern=Array.from({length:16},(_,i)=>[2,6,14].includes(i)?91:[10,15].includes(i)?94:null);
    project.nodes.push(low,high);project.edges.push(cable(low.id,'mix'),cable(high.id,'mix'));
    get('out').params.level=.4;
    project.automation=[{id:'relay_cutoff',nodeId:'f1',param:'cutoff',enabled:true,values:[900,1000,1400,2100,1100,1300,2500,1700,900,1200,1600,2400,1100,1900,2700,1500]}];
  }
  validateProject(project); return project;
}
