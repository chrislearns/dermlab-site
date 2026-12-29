// Shared display and shortcuts. The caller alone decides what an answer does.
const el = (tag, text, cls) => {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (cls) node.className = cls;
  return node;
};
const arrowSymbols = { ArrowRight: '→', ArrowLeft: '←', ArrowDown: '↓' };
export function keyBoxes(choice) {
  const keys = el('span', '', 'shortcut-keys');
  keys.append(el('kbd', choice.key));
  if (arrowSymbols[choice.arrow]) keys.append(' or ', el('kbd', arrowSymbols[choice.arrow]));
  return keys;
}

export function showQuestion(host,q) {
  const subject=el('span','','subject');
  subject.append(el('em',q.emphasis),' '+q.end.replace(/\?$/,''),el('span','?','accent'));
  host.replaceChildren(q.lead+' ',subject);
  host.classList.toggle('long-question',[q.lead,q.emphasis,q.end].join(' ').length>42);
}

export function answerOptions(choices,adjudicate=false) {
  return choices.map(choice=>{
    if (choice.id!=='unsure') return choice;
    if (adjudicate) return {...choice,id:'exclude',label:'Unreviewable',key:'X',arrow:null};
    return {...choice,arrow:'ArrowDown'};
  });
}

export function answerButton(choice,choose,practice=false) {
  const button=el('button','',practice?'practice-choice':'choice');
  if (practice) button.dataset.option=choice.id;
  else button.id=choice.id;
  button.type='button';
  button.disabled=!practice;
  button.setAttribute('aria-label',choice.label);
  button.setAttribute('aria-keyshortcuts',[choice.key,choice.arrow].filter(Boolean).join(' '));
  const icon=document.createElementNS('http://www.w3.org/2000/svg','svg');
  icon.setAttribute('aria-hidden','true');
  icon.setAttribute('viewBox','0 0 24 24');
  const path=document.createElementNS(icon.namespaceURI,'path');
  if (choice.icon==='ic-help') {
    const ring=document.createElementNS(icon.namespaceURI,'circle');
    ring.setAttribute('cx','12');
    ring.setAttribute('cy','12');
    ring.setAttribute('r','9.5');
    icon.append(ring);
    path.setAttribute('d','M9.4 9a2.7 2.7 0 1 1 4.2 2.3c-1.2.8-1.6 1.1-1.6 2.2M12 17h.01');
  } else path.setAttribute('d',choice.icon==='ic-check'?'m4 12 5 5L20 6':'m6 6 12 12M6 18 18 6');
  icon.append(path);
  button.append(icon,choice.label,keyBoxes(choice));
  button.onclick=()=>choose(choice);
  return button;
}

export const shortcut=(options,key)=>options?.find(c=>c.key===key.toUpperCase() || c.arrow===key);
export const swipeAnswer=(options,x,y)=>Math.abs(x)>60 && Math.abs(x)>1.4*Math.abs(y)
  ? options.find(c=>c.swipe===(x>0?'right':'left')) : null;
