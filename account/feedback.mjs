const endpoint = 'https://dermlab-review-11533392174.us-central1.run.app/review';
const labels = {yes:'Yes',no:'No',unsure:'Unsure',exclude:'Unreviewable'};
const dates = new Intl.DateTimeFormat('en-US',{month:'short',day:'numeric',year:'numeric'});
function el(tag,text='',style='') {
  const node=document.createElement(tag);
  node.textContent=text;
  node.className=style;
  return node;
}
function button(text,click,style='text') {
  const node=el('button',text,style);
  node.type='button';
  node.onclick=click;
  return node;
}

export function feedbackSettings({settings,save,refresh,...options}) {
  const card=el('section','','member-tiers feedback-access');
  card.setAttribute('aria-label','Review feedback');
  const bar=el('div','','member-bar');
  const task=el('select');
  task.setAttribute('aria-label','Feedback task');
  for (const entry of settings.tasks) task.add(new Option(entry.name,entry.id));
  task.hidden=task.length < 2;
  const view=button('View photos',()=>{
    if (options.current()) openFeedback({...options,task:task.value});
  });
  view.setAttribute('aria-haspopup','dialog');
  bar.append(el('strong','Review feedback'),view);
  const status=el('p','','tier-status');
  status.setAttribute('role','status');
  const toggle=button('Share with this member',async()=>{
    if (!options.current() || toggle.disabled) return;
    toggle.disabled=true;
    status.textContent='Saving…';
    try {
      const saved=await save({action:'setFeedbackAccess',visible:!settings.visible,revision:settings.revision});
      if (!options.current()) return;
      settings=saved;
      toggle.setAttribute('aria-checked',String(saved.visible));
      status.textContent=saved.visible ? 'This member can now view their feedback.' : 'Sharing is off.';
      toggle.disabled=false;
    } catch {
      if (!options.current()) return;
      status.replaceChildren('Refresh to verify access. ',button('Refresh profile',refresh));
    }
  },'tier-switch');
  toggle.setAttribute('role','switch');
  toggle.setAttribute('aria-checked',String(settings.visible));
  card.append(bar,task,el('p','Finalized photos where a vote was overturned.'),toggle,status);
  return card;
}

function decisions(row,admin) {
  const group=el('div','','feedback-decisions');
  function choice(title,value) {
    const node=el('div');
    const answer=el('strong',labels[value]);
    answer.dataset.answer=value;
    node.append(el('small',title),answer);
    return node;
  }
  const other=row.sameTier && row.sameTier!==row.final;
  group.append(choice(admin?'Their vote':'Your vote',row.answer));
  if (other) group.append(choice('Same tier',row.sameTier));
  group.append(choice('Final decision',row.final));
  return group;
}

function note(row) {
  if (row.sameTier) {
    const result=row.answer===row.final ? ' The final decision later agreed with this vote.' :
      row.final==='exclude' ? ' The photo was later marked unreviewable.' : '';
    return 'Three reviewers in the same tier voted '+labels[row.sameTier]+'.'+result;
  }
  return 'A higher tier decided '+labels[row.final]+'. This difference carries no point penalty.';
}

function pathOf(path) {
  const wrap=el('div','','feedback-path');
  wrap.setAttribute('aria-label','Vote sequence');
  let tier,group;
  for (const entry of path) {
    if (tier!==entry.tier) {
      tier=entry.tier;
      group=el('div');
      group.append(el('small',tier===4?'Admin':'Tier '+tier));
      wrap.append(group);
    }
    const vote=el('span',labels[entry.answer],entry.selected?'selected':'');
    if (entry.selected) vote.title='Selected reviewer';
    group.append(vote);
  }
  return wrap;
}

// Load one protected photo at a time. The browser never receives an archive
// address. Changing viewers, hiding the tab or leaving the project clears it.
export function openFeedback({user,project,task,member,name,signal,current,denied}) {
  if (!current() || signal.aborted) return;
  const dialog=el('dialog','','feedback-dialog');
  dialog.setAttribute('aria-label','Review feedback');
  const head=el('div','','member-bar');
  head.append(el('span',name || 'Your reviews','eyebrow'),button('Close',close));
  const toolbar=el('div','','feedback-toolbar');
  const filter=el('select');
  filter.setAttribute('aria-label','Filter feedback');
  for (const [value,label] of [['all','All overturns'],['sameTier','Same tier'],['higherTier','Higher tier']])
    filter.add(new Option(label,value));
  toolbar.append(el('h2','Review feedback'),filter);
  const stage=el('div','','feedback-image');
  const status=el('div','','feedback-status');
  status.setAttribute('role','status');
  const body=el('section','','feedback-body');
  const controls=el('div','','feedback-nav');
  const prev=button('← Previous',()=>show(index-1),'feedback-prev');
  const next=button('Next →',()=>show(index+1),'feedback-next');
  const count=el('span');
  count.setAttribute('aria-live','polite');
  controls.append(prev,count,next);
  dialog.append(head,toolbar,status,stage,body,controls);
  const life=new AbortController();
  let rows=[],index=0,after,job,url,timer;
  const active=()=>!life.signal.aborted && current() && !signal.aborted && dialog.open;
  const admin=!!member;
  function clear() {
    job?.abort();
    clearTimeout(timer);
    stage.replaceChildren();
    stage.hidden=true;
    body.replaceChildren();
    controls.hidden=true;
    if (url) URL.revokeObjectURL(url);
    url=null;
  }
  function close() {
    if (life.signal.aborted) return;
    life.abort();
    clear();
    rows=[];
    if (dialog.open) dialog.close();
    dialog.remove();
  }
  async function request(action,data,cancel) {
    const token=await user.getIdToken();
    if (!active() || !token) throw Error();
    const response=await fetch(endpoint,{
      method:'POST',credentials:'omit',cache:'no-store',redirect:'error',referrerPolicy:'no-referrer',
      signal:AbortSignal.any([cancel,AbortSignal.timeout(18000)]),
      headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
      body:JSON.stringify({action,admin,project,task,...(admin?{member}:{}),...data}),
    });
    if (!response.ok) throw Object.assign(Error(),{status:response.status});
    if (action!=='feedbackImage') return response.json();
    if (response.headers.get('Content-Type')!=='image/webp') throw Error();
    return response.blob();
  }
  function failed(error,cancel,target) {
    if (!active() || cancel.aborted) return;
    clear();
    if ([401,403,404].includes(error.status)) {
      close();
      denied?.();
      return;
    }
    if (error.status===409) {
      rows=[];
      status.replaceChildren('This decision changed. ',button('Refresh feedback',reset));
    } else status.replaceChildren('Couldn’t load feedback. ',button('Try again',()=>show(target)));
  }
  function reset() {
    rows=[];
    after=undefined;
    show(0);
  }
  async function show(target) {
    if (!active() || target<0) return;
    clear();
    if (document.hidden) return;
    const cancel=(job=new AbortController()).signal;
    const valid=()=>active() && !cancel.aborted;
    status.textContent='Loading feedback…';
    try {
      while (target>=rows.length && (!rows.length || after)) {
        const page=await request('feedback',{filter:filter.value,after},cancel);
        if (!valid()) return;
        rows.push(...page.rows);
        if (page.next && page.next===after) throw Error();
        after=page.next || undefined;
        if (!after) break;
      }
      if (!rows.length) {
        status.textContent=filter.value==='all' ? 'No finalized overturns yet.' : 'No finalized overturns for this filter.';
        return;
      }
      index=Math.min(target,rows.length-1);
      const row=rows[index];
      const pick={vote:row.vote,revision:row.revision};
      const bytes=await request('feedbackImage',pick,cancel);
      if (!valid()) return;
      const photo=new Image();
      photo.alt='Previously reviewed photo';
      photo.draggable=false;
      photo.src=url=URL.createObjectURL(bytes);
      await photo.decode();
      if (!valid()) return;
      const tag=row.sameTier ? 'Same-tier overturn' : 'Higher-tier decision';
      const meta=el('div','','feedback-meta');
      meta.append(el('span',tag),el('time',dates.format(row.at)));
      stage.append(photo);
      stage.hidden=false;
      body.append(meta,decisions(row,admin),el('p',note(row)));
      if (admin && row.path?.length) body.append(pathOf(row.path));
      status.replaceChildren();
      count.textContent=after?'Photo '+(index+1):(index+1)+' of '+rows.length;
      prev.disabled=index===0;
      next.disabled=!after && index+1===rows.length;
      controls.hidden=false;
      const check=async()=>{
        try {
          const result=await request('feedbackCheck',pick,cancel);
          if (valid() && !result.current) throw Object.assign(Error(),{status:403});
          if (valid()) timer=setTimeout(check,30000);
        } catch(error) { failed(error,cancel,index); }
      };
      timer=setTimeout(check,30000);
    } catch (error) { failed(error,cancel,target); }
  }
  filter.onchange=reset;
  dialog.onkeydown=event=>{
    if (controls.hidden || event.target===filter || event.altKey || event.metaKey || event.ctrlKey) return;
    if (event.key==='ArrowRight' && !next.disabled) next.click();
    if (event.key==='ArrowLeft' && !prev.disabled) prev.click();
  };
  dialog.oncancel=event=>{event.preventDefault();close()};
  dialog.onclose=close;
  signal.addEventListener('abort',close,{once:true,signal:life.signal});
  window.addEventListener('pagehide',close,{signal:life.signal});
  document.addEventListener('visibilitychange',()=>{
    if (document.hidden) clear();
    else show(index);
  },{signal:life.signal});
  document.body.append(dialog);
  dialog.showModal();
  reset();
}
