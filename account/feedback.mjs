import { answerButton, answerOptions, shortcut, showQuestion, swipeAnswer } from './review/choices.mjs?v=1';

const endpoint = 'https://dermlab-review-11533392174.us-central1.run.app/review';
const messagesEndpoint = new URL('/messages',endpoint).href;
const labels = {yes:'Yes',no:'No',unsure:'Unsure',exclude:'Unreviewable',pending:'Pending',none:'No decision'};
const decisionFilters = [['photos','All photos'],['yes','Marked Yes'],['no','Marked No'],['unsure','Marked Unsure']];
const dates = new Intl.DateTimeFormat('en-US',{month:'short',day:'numeric',year:'numeric'});
const times = new Intl.DateTimeFormat('en-US',{hour:'numeric',minute:'2-digit'});
const listSize=12;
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
      status.textContent=saved.visible ? 'Overturn history is on.' : 'Overturn history is off. Messages are managed separately.';
      toggle.disabled=false;
    } catch {
      if (!options.current()) return;
      status.replaceChildren('Refresh to verify access. ',button('Refresh profile',refresh));
    }
  },'tier-switch');
  toggle.setAttribute('role','switch');
  toggle.setAttribute('aria-checked',String(settings.visible));
  card.append(bar,task,el('p','Browse all decisions or send selected examples. The switch shares finalized same-tier overturns only.'),toggle,status);
  return card;
}

function decisions(row,admin,practice) {
  const group=el('div','','feedback-decisions');
  function choice(title,value) {
    const node=el('div');
    const answer=el('strong',labels[value]);
    answer.dataset.answer=value;
    node.append(el('small',title),answer);
    return node;
  }
  const other=row.final && row.sameTier && row.sameTier!==row.final;
  group.append(choice(admin?'Their vote':practice?'Original vote':'Your vote',row.answer));
  if (practice) group.append(choice('This time',practice));
  else if (other) group.append(choice('Same tier',row.sameTier));
  group.append(admin ? choice('Final decision',row.final || 'pending') : choice('Your tier',row.final || 'none'));
  return group;
}

function note(row) {
  if (row.scope==='tier') {
    if (!row.final) return 'Your tier did not reach a decision.';
    if (row.creditOnly) return 'You received credit for this vote.';
    if (row.sameTier) return 'Three reviewers in your tier voted '+labels[row.sameTier]+'.';
    if (row.answer==='unsure') return 'Your original vote was Unsure.';
    return row.answer===row.final ? 'Your original vote matched your tier’s decision.' : '';
  }
  if (row.paused) return 'Sharing is unavailable while this batch is paused.';
  if (!row.final) return 'You can share this photo once the review is final.';
  if (row.creditOnly) return 'This vote earned credit and was outside the deciding sequence.';
  if (row.sameTier) {
    const result=row.answer===row.final ? ' The final decision later agreed with this vote.' :
      row.final==='exclude' ? ' The photo was later marked unreviewable.' : '';
    return 'Three reviewers in the same tier voted '+labels[row.sameTier]+'.'+result;
  }
  if (row.higherTier) return 'A higher tier decided '+labels[row.final]+'. This difference carries no point penalty.';
  if (row.final==='exclude') return 'The photo was marked unreviewable.';
  if (row.answer==='unsure') return 'The original vote was Unsure.';
  return row.answer===row.final ? 'The original vote matched the final decision.' : '';
}

function category(row) {
  if (row.creditOnly) return 'Credit only';
  if (!row.final) return 'In review';
  if (row.sameTier) return 'Same-tier overturn';
  if (row.higherTier) return 'Higher-tier decision';
  if (row.final==='exclude') return 'Unreviewable';
  if (row.answer==='unsure') return 'Marked Unsure';
  return row.answer===row.final ? 'Matched final decision' : 'Reviewed';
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
    if (entry.final) {
      const result=el('strong','Final: '+labels[entry.final],'feedback-tier-final');
      result.dataset.answer=entry.final;
      group.append(result);
    }
  }
  return wrap;
}

// Keep the draft scoped to this viewer. Selected rows contain only decision
// metadata, never bytes, signed URLs or a writable reference to another user.
function messageQueue({user,project,task,member,name,life,active,preview,compose,browse}) {
  const selected=new Map();
  const bar=el('div','','feedback-actions');
  const toggle=button('+ Add to message',select,'feedback-add');
  const review=button('Message',start,'feedback-compose');
  review.disabled=true;
  const notice=el('div','','feedback-note');
  notice.setAttribute('role','status');
  bar.append(toggle,review);
  const panel=el('div','','feedback-draft');
  panel.hidden=true;
  const photos=el('div','','feedback-picks');
  const title=el('h2','Message '+name);
  const hint=el('p','Only the selected photos are attached. Tap one to preview it.');
  const label=el('label','Your message');
  const draft=el('textarea');
  const suggestion='Could you take another look at the selected photos and compare your votes with your tier’s decisions?';
  draft.rows=3;
  draft.maxLength=1200;
  draft.autocomplete='off';
  draft.placeholder='Write a note about these reviews…';
  label.append(draft);
  const feedback=el('p','','feedback-send-status');
  feedback.setAttribute('role','status');
  const bottom=el('div','','feedback-actions');
  const back=button('Keep selecting',resume,'feedback-add');
  const send=button('Send',deliver,'feedback-compose');
  bottom.append(back,send);
  panel.append(title,hint,photos,label,el('small','Leave out patient information.'),feedback,bottom);
  let row,sending=false,last;
  const plural=n=>n===1?'1 photo':n+' photos';
  const includes=item=>!!item && selected.get(item.vote)?.revision===item.revision;
  const disabled=item=>!item?.final || !!item.paused || (selected.size>=20 && !selected.has(item.vote));
  function display(current,list=false) {
    row=current;
    const picked=includes(row);
    toggle.hidden=list;
    toggle.textContent=picked?'✓ Selected':'+ Add to message';
    toggle.title=picked?'Remove from message':'Add to message';
    toggle.setAttribute('aria-pressed',String(picked));
    toggle.disabled=disabled(row);
    review.disabled=!selected.size;
    review.textContent='Message ('+selected.size+')';
    bar.hidden=!list && !row && !selected.size;
    if (selected.size===20) notice.textContent='Up to 20 photos per message.';
    else if (notice.textContent.startsWith('Up to ')) notice.textContent='';
  }
  function selectItem(item) {
    if (sending || disabled(item)) return;
    notice.textContent='';
    if (includes(item)) selected.delete(item.vote);
    else selected.set(item.vote,item);
  }
  function select() {
    selectItem(row);
    display(row);
  }
  function start() {
    if (!active() || !selected.size || sending) return;
    compose();
    if (!draft.value && !last) draft.value=suggestion;
    panel.hidden=false;
    feedback.textContent='';
    render();
    back.focus({preventScroll:true});
  }
  function resume() {
    if (sending) return;
    panel.hidden=true;
    browse();
  }
  function render() {
    photos.replaceChildren();
    for (const [i,item] of [...selected.values()].entries()) {
      const line=el('div');
      const inspect=button('',()=>preview([...selected.values()],i),'feedback-inspect');
      inspect.setAttribute('aria-label','Preview photo '+(i+1));
      inspect.append(el('b',String(i+1)),el('span',labels[item.answer]+' → '+labels[item.final]),
        el('small',dates.format(item.at)));
      const remove=button('×',()=>{
        if (sending) return;
        selected.delete(item.vote);
        feedback.textContent='';
        if (!selected.size) return resume();
        render();
      },'feedback-remove');
      remove.setAttribute('aria-label','Remove photo '+(i+1));
      line.append(inspect,remove);
      photos.append(line);
    }
    send.textContent='Send '+plural(selected.size);
    send.disabled=!draft.value.trim() || !selected.size;
  }
  draft.oninput=()=>{send.disabled=sending || !draft.value.trim() || !selected.size;};
  async function deliver() {
    if (!active() || sending || send.disabled || !selected.size || !draft.value.trim()) return;
    const items=[...selected.values()].map(({vote,revision})=>({vote,revision}));
    const body={action:'sendFeedback',project,peer:member,text:draft.value.trim(),feedback:{task,items}};
    const fingerprint=JSON.stringify(body);
    if (last?.fingerprint!==fingerprint) last={fingerprint,requestId:crypto.randomUUID()};
    sending=true;
    const inputs=panel.querySelectorAll('button,textarea');
    inputs.forEach(input=>input.disabled=true);
    feedback.textContent='Sending…';
    try {
      const token=await user.getIdToken();
      if (!active() || !token) throw Error();
      const result=await fetch(messagesEndpoint,{
        method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
        credentials:'omit',cache:'no-store',redirect:'error',referrerPolicy:'no-referrer',
        signal:AbortSignal.any([life.signal,AbortSignal.timeout(18000)]),
        body:JSON.stringify({...body,requestId:last.requestId}),
      });
      if (!result.ok) throw Object.assign(Error(),{status:result.status});
      const {entry}=await result.json();
      if (!entry?.mine || entry.feedback?.count!==items.length) throw Error();
      if (!active()) return;
      notice.textContent='Sent '+plural(items.length)+' to '+name+'. Manage sharing in Messages.';
      selected.clear();
      last=null;
      draft.value='';
    } catch (error) {
      if (!active()) return;
      feedback.textContent=error.status===409?'A photo or conversation changed. Review your selection and try again.':
        [401,403,404].includes(error.status)?'Access changed. Check membership and tutorial completion.':
        error.status===429?'Please wait a minute before sending.':
        error.status===400?'Check your note and selected photos.':
        'Delivery unconfirmed. Retry the same message or check Messages.';
    } finally {
      sending=false;
      if (active()) {
        inputs.forEach(input=>input.disabled=false);
        if (!selected.size) resume();
      }
    }
  }
  display(null);
  life.signal.addEventListener('abort',()=>{selected.clear();draft.value='';last=null;},{once:true});
  return {bar,notice,panel,display,includes,disabled,selectItem,canClose:()=>!sending &&
    ((!selected.size && (!draft.value.trim() || draft.value===suggestion)) || window.confirm('Discard this message and selection?'))};
}

// Load one protected photo at a time. The browser never receives an archive
// address. Changing viewers, hiding the tab or leaving the project clears it.
export function openFeedback({user,project,task,member,name,signal,current,denied,message,preview,startAt=0}) {
  if (!current() || signal.aborted) return;
  const dialog=el('dialog','','feedback-dialog');
  dialog.setAttribute('aria-label','Review feedback');
  const head=el('div','','member-bar');
  head.append(el('span',name || 'Your reviews','eyebrow'),button('Close',dismiss));
  const toolbar=el('div','','feedback-toolbar');
  const filter=el('select');
  filter.setAttribute('aria-label','Filter feedback');
  if (member && !message && !preview) {
    for (const [value,label] of [['all','All overturns'],['sameTier','Same tier'],['higherTier','Higher tier'],...decisionFilters])
      filter.add(new Option(label,value));
  }
  toolbar.append(el('h2',preview?'Selected photos':message?'Shared feedback':'Review feedback'));
  const sort=el('select');
  const photoView=button('Photo',()=>setView(false,index),'feedback-mode');
  const listView=button('List',()=>setView(true,index),'feedback-mode');
  let listing=false;
  if (filter.length) {
    const modes=el('div','','feedback-modes');
    modes.setAttribute('role','group');
    modes.setAttribute('aria-label','Feedback view');
    photoView.setAttribute('aria-pressed','true');
    listView.setAttribute('aria-pressed','false');
    modes.append(photoView,listView);
    const options=el('div','','feedback-options');
    sort.setAttribute('aria-label','Sort by vote time');
    sort.add(new Option('Newest first','newest'));
    sort.add(new Option('Oldest first','oldest'));
    options.append(filter,sort);
    toolbar.append(modes,options);
  }
  const stage=el('div','','feedback-image');
  const status=el('div','','feedback-status');
  status.setAttribute('role','status');
  const body=el('section','','feedback-body');
  const controls=el('div','','feedback-nav');
  const prev=button('← Previous',()=>show(listing?pageStart()-listSize:index-1),'feedback-prev');
  const next=button('Next →',()=>show(listing?pageStart()+listSize:index+1),'feedback-next');
  const count=el('span');
  count.setAttribute('aria-live','polite');
  controls.append(prev,count,next);
  const viewer=el('div','','feedback-viewer');
  viewer.append(toolbar,status,stage,body,controls);
  dialog.append(head,viewer);
  const life=new AbortController();
  let rows=[],index=0,after,job,url,timer;
  const active=()=>!life.signal.aborted && current() && !signal.aborted && dialog.open;
  const admin=!!member;
  const recipient=!!message && !admin;
  const responses=new Map();
  let practice,answerKey;
  const queue=admin && member!==user.uid && !message && !preview ?
    messageQueue({user,project,task,member,name,life,active,
      preview:(items,i)=>openFeedback({user,project,task,member,name,signal:life.signal,
        current:active,denied:()=>{close();denied?.();},preview:items,startAt:i}),
      compose:()=>{clear();viewer.hidden=true;dialog.scrollTop=0;},
      browse:()=>{viewer.hidden=false;show(index);},
    }) : null;
  if (queue) {
    dialog.classList.add('feedback-selectable');
    viewer.append(queue.bar,queue.notice);
    dialog.append(queue.panel);
  }
  function dismiss() { if (!queue || queue.canClose()) close(); }
  function clear() {
    answerKey=null;
    stage.onpointerdown=stage.onpointermove=stage.onpointerup=stage.onpointercancel=null;
    delete stage.dataset.drag;
    job?.abort();
    clearTimeout(timer);
    stage.replaceChildren();
    stage.hidden=true;
    body.replaceChildren();
    controls.hidden=true;
    queue?.display(null);
    if (url) URL.revokeObjectURL(url);
    url=null;
  }
  function close() {
    if (life.signal.aborted) return;
    life.abort();
    clear();
    rows=[];
    responses.clear();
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
      body:JSON.stringify({action,admin,project,task,...(message?{message}:admin?{member}:{}),...data}),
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
      if (preview) status.textContent='This decision changed. Remove this photo from your message.';
      else status.replaceChildren('This decision changed. ',button('Refresh feedback',reset));
    } else status.replaceChildren('Couldn’t load feedback. ',button('Try again',()=>show(target)));
  }
  function reset() {
    rows=preview || [];
    after=undefined;
    index=startAt;
    show(startAt);
  }
  function setView(list,target) {
    if (listing===list) return;
    listing=list;
    photoView.setAttribute('aria-pressed',String(!list));
    listView.setAttribute('aria-pressed',String(list));
    dialog.scrollTop=0;
    (list?listView:photoView).focus({preventScroll:true});
    show(target);
  }
  function pageStart() { return Math.floor(index/listSize)*listSize; }
  function showList() {
    const start=pageStart(),end=Math.min(start+listSize,rows.length);
    const list=el('div','','feedback-list');
    const choices=[];
    function update() {
      queue.display(null,true);
      for (const [box,row] of choices) {
        box.checked=queue.includes(row);
        box.disabled=queue.disabled(row);
      }
    }
    for(let i=start;i<end;i++) {
      const row=rows[i],line=el('div','','feedback-line');
      const inspect=button('',()=>setView(false,i),'feedback-open');
      if (i===index) inspect.setAttribute('aria-current','true');
      const meta=el('span','','feedback-info');
      const when=el('time',dates.format(row.at)+' · '+times.format(row.at));
      when.dateTime=new Date(row.at).toISOString();
      meta.append(el('strong',category(row)),when);
      const votes=el('span','','feedback-pair');
      const outcome=row.final || 'pending';
      const answer=el('b',labels[row.answer]),final=el('b',labels[outcome]);
      answer.dataset.answer=row.answer;
      final.dataset.answer=outcome;
      votes.append(answer,' → ',final);
      inspect.append(meta,votes);
      inspect.setAttribute('aria-label','Open photo '+(i+1)+', '+when.textContent+', '+category(row)+
        ', their vote '+labels[row.answer]+', final '+labels[outcome]);
      if (queue) {
        const label=el('label');
        const box=el('input');
        box.type='checkbox';
        box.setAttribute('aria-label','Include photo '+(i+1)+' in message');
        box.onchange=()=>{queue.selectItem(row);update();};
        choices.push([box,row]);
        label.append(box);
        line.append(label);
      }
      line.append(inspect);
      list.append(line);
    }
    if (queue) update();
    const legend=el('div','','feedback-legend');
    legend.append(el('span','Review'),el('span','Their vote → Final'));
    body.append(legend,list);
    count.textContent=(start+1)+'–'+end+(after?'':' of '+rows.length);
    prev.disabled=start===0;
    next.disabled=!after && end>=rows.length;
    controls.hidden=false;
    status.replaceChildren();
    const selected=list.querySelector('[aria-current]');
    if (selected && selected.offsetTop+selected.offsetHeight>list.clientHeight)
      list.scrollTop=selected.offsetTop-(list.clientHeight-selected.offsetHeight)/2;
  }
  // Practice is entirely local. The only network operations in this viewer
  // reauthorize the message and its exact decision versions for display.
  function exercise(row,valid) {
    const options=answerOptions(practice.choices);
    const total=rows.length;
    const last=index===total-1;
    const key=row.vote+':'+row.revision;
    const prompt=el('h2','','practice-prompt');
    prompt.tabIndex=-1;
    showQuestion(prompt,practice.question);
    const progress=el('div','','practice-progress');
    const meter=el('progress');
    meter.max=total;
    meter.setAttribute('aria-label','Shared photos reviewed');
    const position=el('span');
    progress.append(position,meter);
    const choices=el('div','','practice-buttons');
    choices.setAttribute('role','group');
    choices.setAttribute('aria-label','Classify this photo');
    const hint=el('p','Practice only. Your votes and points stay the same.','practice-hint');
    const tip=el('span','Swipe left for No · right for Yes','practice-touch');
    const result=el('div','','practice-result');
    result.setAttribute('aria-live','polite');
    body.append(progress,prompt,choices,tip,hint,result);
    const cue=el('span','','practice-cue');
    cue.hidden=true;
    stage.append(cue);
    stage.setAttribute('aria-label','Shared photo');
    const retry=button('Try again',()=>{
      if (!valid()) return;
      responses.delete(key);
      paint();
      prompt.focus({preventScroll:true});
    },'practice-again');
    function paint() {
      const answer=responses.get(key);
      meter.value=rows.filter(r=>responses.has(r.vote+':'+r.revision)).length;
      position.textContent='Photo '+(index+1)+' of '+total;
      choices.replaceChildren();
      result.replaceChildren();
      choices.hidden=tip.hidden=hint.hidden=!!answer;
      if (answer) {
        result.append(decisions(row,false,answer),el('p',note(row)),retry);
      } else {
        for (const option of options) choices.append(answerButton(option,choose,true));
      }
      next.disabled=!answer;
      next.textContent=last?'Done':'Next photo →';
      next.onclick=()=>{if (valid() && !next.disabled) last?close():show(index+1);};
      prev.disabled=index===0;
      count.textContent=meter.value+' reviewed';
      dialog.scrollTop=0;
    }
    function choose(choice) {
      if (!valid() || document.hidden || responses.has(key) || !choice) return;
      responses.set(key,choice.id);
      paint();
      next.focus({preventScroll:true});
    }
    answerKey=event=>{
      if (!valid()) return;
      const choice=shortcut(options,event.key);
      if (!choice) return;
      event.stopPropagation();
      event.preventDefault();
      if (event.repeat || event.shiftKey || event.isComposing) return;
      if (!responses.has(key)) choose(choice);
      else if (event.key==='ArrowRight' && !last) next.click();
      else if (event.key==='ArrowLeft' && index>0) prev.click();
    };
    let drag;
    stage.onpointerdown=event=>{
      if (!valid() || responses.has(key) || !event.isPrimary || event.pointerType==='mouse') return;
      drag={id:event.pointerId,x:event.clientX,y:event.clientY};
      if (event.isTrusted) stage.setPointerCapture(event.pointerId);
    };
    stage.onpointermove=event=>{
      if (drag?.id!==event.pointerId) return;
      const x=event.clientX-drag.x;
      cue.hidden=Math.abs(x)<=22 || Math.abs(x)<=Math.abs(event.clientY-drag.y)*1.4;
      if (cue.hidden) delete stage.dataset.drag;
      else {
        stage.dataset.drag=x>0?'yes':'no';
        cue.textContent=labels[stage.dataset.drag];
      }
    };
    stage.onpointerup=stage.onpointercancel=event=>{
      if (drag?.id!==event.pointerId) return;
      const choice=swipeAnswer(options,event.clientX-drag.x,event.clientY-drag.y);
      drag=null;
      cue.hidden=true;
      delete stage.dataset.drag;
      if (event.type==='pointerup') choose(choice);
    };
    paint();
    prompt.focus({preventScroll:true});
  }

  async function show(target,recheck=false) {
    if (!active() || target<0) return;
    clear();
    if (document.hidden || viewer.hidden) return;
    const cancel=(job=new AbortController()).signal;
    const valid=()=>active() && !cancel.aborted;
    status.textContent='Loading feedback…';
    try {
      const needed=listing?(Math.floor(target/listSize)+1)*listSize:target+1;
      while (needed>rows.length && (!rows.length || after)) {
        const page=await request('feedback',message?{}:{filter:admin?filter.value:'sameTier',after,
          ...(sort.value==='oldest'?{sort:sort.value}:{})},cancel);
        if (!valid()) return;
        if (recipient) {
          if (page.next) throw Error();
          practice=page.practice;
          if (practice) {
            dialog.classList.add('feedback-practice');
            toolbar.hidden=true;
            head.firstElementChild.textContent='Shared photos · Practice';
            dialog.setAttribute('aria-label','Practice shared photos');
          }
        }
        // During a rolling release an older API may still supply an overall
        // verdict. Only use a scoped result or an explicit same-tier decision.
        if (admin) rows.push(...page.rows);
        else for (const {vote,revision,at,answer,creditOnly,sameTier,scope,final} of page.rows) {
          rows.push({vote,revision,at,answer,creditOnly,sameTier,scope:'tier',
            final:scope==='tier' ? final : sameTier || null});
        }
        if (page.next && page.next===after) throw Error();
        after=page.next || undefined;
        if (!after) break;
      }
      if (!rows.length) {
        status.textContent=message?'These photos are no longer available.':
          !admin?'No finalized same-tier overturns yet.':
          filter.value==='photos'?'No active reviews yet.':
          decisionFilters.some(([value])=>value===filter.value)?'No photos marked '+labels[filter.value]+'.':
          filter.value==='all' ? 'No finalized overturns yet.' : 'No finalized overturns for this filter.';
        return;
      }
      index=Math.min(target,rows.length-1);
      const row=rows[index];
      const pick={vote:row.vote,revision:row.revision};
      const check=async()=>{
        try {
          const result=await request('feedbackCheck',pick,cancel);
          if (valid() && !result.current) throw Object.assign(Error(),{status:403});
          if (valid()) timer=setTimeout(check,30000);
        } catch(error) { failed(error,cancel,index); }
      };
      if (listing) {
        if (recheck) {
          const result=await request('feedbackCheck',pick,cancel);
          if (!valid()) return;
          if (!result.current) throw Object.assign(Error(),{status:403});
        }
        showList();
        timer=setTimeout(check,30000);
        return;
      }
      const bytes=await request('feedbackImage',pick,cancel);
      if (!valid()) return;
      const photo=new Image();
      photo.alt='Previously reviewed photo';
      photo.draggable=false;
      photo.src=url=URL.createObjectURL(bytes);
      await photo.decode();
      if (!valid()) return;
      const tag=category(row);
      const meta=el('div','','feedback-meta');
      meta.append(el('span',tag),el('time',dates.format(row.at)+(filter.length?' · '+times.format(row.at):'')));
      stage.append(photo);
      stage.hidden=false;
      if (!practice) {
        body.append(meta,decisions(row,admin));
        if (row.paused || !row.final || row.creditOnly || row.sameTier || row.higherTier)
          body.append(el('p',note(row)));
        if (admin && row.path?.length) body.append(pathOf(row.path));
      }
      status.replaceChildren();
      count.textContent=after?'Photo '+(index+1):(index+1)+' of '+rows.length;
      prev.disabled=index===0;
      next.disabled=!after && index+1===rows.length;
      controls.hidden=false;
      if (practice) exercise(row,valid);
      queue?.display(row);
      timer=setTimeout(check,30000);
    } catch (error) { failed(error,cancel,target); }
  }
  sort.onchange=filter.onchange=reset;
  dialog.onkeydown=event=>{
    if (viewer.hidden || controls.hidden || event.target===filter || event.target===sort || event.altKey || event.metaKey || event.ctrlKey) return;
    if (answerKey) return answerKey(event);
    if (event.key==='ArrowRight' && !next.disabled) next.click();
    if (event.key==='ArrowLeft' && !prev.disabled) prev.click();
  };
  dialog.oncancel=event=>{event.preventDefault();dismiss()};
  dialog.onclose=close;
  signal.addEventListener('abort',close,{once:true,signal:life.signal});
  window.addEventListener('pagehide',close,{signal:life.signal});
  document.addEventListener('visibilitychange',()=>{
    if (document.hidden) clear();
    else if (!viewer.hidden) show(index,true);
  },{signal:life.signal});
  document.body.append(dialog);
  dialog.showModal();
  reset();
}
