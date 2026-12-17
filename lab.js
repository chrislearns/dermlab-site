'use strict';
const $=s=>document.querySelector(s), all=s=>[...document.querySelectorAll(s)];
const slides=all('#slides img');
const plates=[
 {name:'Keratinocytes',color:'#ff774f', x:68,y:45,note:'Trace the boundaries between the cells. Switch to Edges to see where a gradual change in brightness becomes a sharp contour.'},
 {name:'Melanocyte',color:'#ffba56',x:47,y:49,note:'Follow a branch away from the cell body. Which of the fine extensions still stand out when you remove the color?'},
 {name:'Collagen fibers',color:'#f7a3aa',x:58,y:52,note:'Compare a single strand with the bundle around it. Texture brings out small changes in brightness along the fibers.'}
];
const models=[
 {name:'DermLab Embed',task:'Image embeddings',question:'Which images share visual features?',input:'One RGB image',output:'A vector of image features',use:'Compare images by the distance between their vectors. A retrieval study could test whether similar textures stay close across different cameras.',test:'Hold out entire patients and devices. Compare the nearest matches with and without borders, rulers and lighting changes.'},
 {name:'DermLab Trace',task:'Segmentation',question:'Where does a region begin and end?',input:'One image with an optional point prompt',output:'A pixel mask aligned with the input',use:'Outline a region of interest for review by an annotator. Compare its boundary with outlines drawn independently by several readers.',test:'Measure boundary error separately for faint edges, hair occlusion and low contrast. Keep disagreements between readers visible.'},
 {name:'DermLab Align',task:'Image–text retrieval',question:'Can a phrase retrieve a visual pattern?',input:'A text description and a collection of images',output:'A ranked list of images with similarity scores',use:'Search an image archive using descriptions such as “fine parallel lines.” Compare the results for several ways of describing the same pattern.',test:'Test synonyms and negation. Check whether the rankings change across image sources, skin tones and acquisition conditions.'}
];
const arrow='<svg aria-hidden="true"><use href="#out"/></svg>';
const drawer=$('#drawer'), atlas=$('#atlas'), hero=$('.hero'), menu=$('nav');
const show=(html)=>{
 $('#detail').innerHTML=html;
 if(!drawer.open)drawer.showModal();
 drawer.scrollTop=0;
 $('#drawer .close').focus({preventScroll:true});
};
models.forEach((m,i)=>{
 const row=document.createElement('button');
 row.className='row';
 row.innerHTML='<img src="'+slides[i].src+'" alt=""><strong>'+m.name+'</strong><small>'+m.task+'</small><span class="micro">Preview</span><span class="circle">'+arrow+'</span>';
 row.onclick=()=>card(i);
 $('#index').append(row);
});
function card(i){
 const m=models[i];
 const entries=[['Research question',m.question],['Input',m.input],['Output',m.output],['Example study',m.use],['Evaluation plan',m.test]];
 const notice='Illustrative model card. No weights or performance results have been released. Research only.';
 show('<div class="micro">Preview / '+m.task+'</div><h2 id="detailTitle">'+m.name+'</h2><img src="'+slides[i].src+'" alt=""><p>'+notice+'</p>'+entries.map(([k,v])=>'<h3>'+k+'</h3><p>'+v+'</p>').join('')+'<a class="primary" id="save">Download card (.md) ↓</a>');
 const file=['# '+m.name+' — '+m.task,notice,...entries.map(([k,v])=>'## '+k+'\n'+v)].join('\n\n');
 $('#save').href='data:text/markdown;charset=utf-8,'+encodeURIComponent(file);
 $('#save').download=m.name.replace(' ','-')+'-preview.md';
}
all('.guide').forEach(btn=>btn.onclick=()=>{
 show('<div class="micro">Research resources</div><h2 id="detailTitle">Release <em>guide</em></h2><p>We are preparing our first public release. Until then, the index shows examples of the research questions and documentation you can expect.</p><h3>01 &nbsp; Choose a task</h3><p>Start with the output your study needs. Embeddings let you compare images, masks describe regions, and retrieval models rank matches to a query.</p><h3>02 &nbsp; Review the model card</h3><p>Compare your images with the training and evaluation settings. Look for differences in devices, lighting and representation across skin tones.</p><h3>03 &nbsp; Check the license</h3><p>Before using a checkpoint, confirm the terms for research, fine-tuning, redistribution and commercial applications.</p><h3>04 &nbsp; Reproduce a baseline</h3><p>Record the release version and file checksum. Run the supplied example first, then evaluate on independent, appropriately authorized data.</p><a class="primary" href="#models">Browse preview cards ↓</a>');
 $('#detail a').onclick=()=>drawer.close();
});
all('dialog').forEach(d=>{
 d.querySelector('.close').onclick=()=>d.close();
 d.onclick=e=>{if(e.target===d && e.clientX<d.getBoundingClientRect().left)d.close()};
});
function nav(open){menu.classList.toggle('open',open);$('#hamburger').setAttribute('aria-expanded',open)}
$('#hamburger').onclick=()=>nav(!menu.classList.contains('open'));
document.addEventListener('click',e=>{if(!e.target.closest('#hamburger'))nav(false)});
document.addEventListener('keydown',e=>{
 if(e.key==='Escape'&&menu.classList.contains('open')){nav(false);$('#hamburger').focus()}
});
let index=0;

function select(i){
 index=(i+plates.length)%plates.length;
 let p=plates[index];
 slides.forEach((s,n)=>{s.classList.toggle('active',n===index);s.setAttribute('aria-hidden',n!==index)});
 document.documentElement.style.setProperty('--accent',p.color);
 $('#num').textContent='0'+(index+1);
 $('.counter i').style.transform='translateX('+index*100+'%)';
 $('.caption span').textContent=p.name;
 $('#inspect').style.left=p.x+'%';$('#inspect').style.top=p.y+'%';
 if(atlas.open)loadPlate();
}
all('.prev,.next').forEach(b=>b.onclick=()=>select(index+(b.matches('.next')?1:-1)));
let start;
$('.scene').addEventListener('touchstart',e=>start=e.touches[0],{passive:true});
$('.scene').addEventListener('touchend',e=>{
 const dx=e.changedTouches[0].clientX-start.clientX,dy=e.changedTouches[0].clientY-start.clientY;
 if(Math.abs(dx)>55&&Math.abs(dx)>Math.abs(dy)*1.5)select(index-Math.sign(dx));
});
select(0);

// Floating motes drift at independent depths and gently follow the pointer.
const dust=$('#dust'),ctx=dust.getContext('2d'),reduce=matchMedia('(prefers-reduced-motion: reduce)');
const motes=Array.from({length:95},()=>[Math.random(),Math.random(),Math.random(),Math.random()*6.28]);
let px=0,py=0,dx=0,dy=0,clock=0,last=0,raf,visible=true,paused=reduce.matches;
function fit(){
 const ratio=Math.min(2,devicePixelRatio||1);
 dust.width=dust.clientWidth*ratio;dust.height=dust.clientHeight*ratio;
 ctx.setTransform(ratio,0,0,ratio,0,0);
}
new ResizeObserver(fit).observe(dust);
hero.onpointermove=e=>{px=e.clientX/innerWidth-.5;py=e.clientY/innerHeight-.5};
hero.onpointerleave=()=>{px=py=0};
function tick(t){
 raf=requestAnimationFrame(tick);
 clock+=Math.min(t-last,50)*.001;last=t;
 dx+=(px-dx)*.045;dy+=(py-dy)*.045;
 const w=dust.clientWidth,h=dust.clientHeight;
 ctx.clearRect(0,0,w,h);ctx.fillStyle=plates[index].color;
 slides[0].parentElement.style.translate=dx*10+'px '+dy*10+'px';
 for(const [u,v,d,a] of motes){
 const x=u*w+Math.sin(clock*.23+a)*18+dx*d*50,y=((v+1-clock*.007*(.3+d)%1)%1)*h+dy*d*45;
 ctx.globalAlpha=(.45+.3*Math.sin(clock+a))*Math.min(1,u*5,v*10)*Math.min(1,Math.max(0,1-y/h)*6);
 ctx.beginPath();ctx.arc(x,y,.4+d*d*1.7,0,Math.PI*2);ctx.fill();
 }
}
function motion(){
 cancelAnimationFrame(raf);
 document.body.classList.toggle('paused',paused);
 $('#pause').setAttribute('aria-label',paused?'Play motion':'Pause motion');
 if(!paused&&visible&&!document.hidden&&!atlas.open&&!drawer.open)raf=requestAnimationFrame(tick);
}
$('#pause').onclick=()=>{paused=!paused;motion()};
reduce.onchange=e=>{paused=e.matches;motion()};
document.addEventListener('visibilitychange',motion);
new IntersectionObserver(([e])=>{visible=e.isIntersecting;motion()}).observe(hero);
all('dialog').forEach(d=>new MutationObserver(motion).observe(d,{attributes:true,attributeFilter:['open']}));
motion();

// Cache the spatial filters once per plate, then sample only the loupe each frame.
const lens=$('#lens'),g=lens.getContext('2d'),zoom=$('#zoom'),modes=all('.modes button');
let mode=0,point=[.5,.5],filtered=[],ready=false;
function filterImage(image,style){
 const c=document.createElement('canvas'),w=c.width=900,h=c.height=900;
 const a=c.getContext('2d');a.drawImage(image,0,0,w,h);
 const frame=a.getImageData(0,0,w,h),pixels=frame.data,L=new Float32Array(w*h);
 for(let i=0;i<L.length;i++)L[i]=.3*pixels[4*i]+.59*pixels[4*i+1]+.11*pixels[4*i+2];
 for(let i=w+1;i<L.length-w-1;i++){
 const v=style===1?Math.hypot(L[i+1]-L[i-1],L[i+w]-L[i-w])*3.6:
  123+5*(L[i]-(L[i+1]+L[i-1]+L[i+w]+L[i-w])/4);
 pixels[i*4]=v*1.1;pixels[i*4+1]=v;pixels[i*4+2]=v*.9;
 }
 a.putImageData(frame,0,0);return c;
}
function draw(){
 if(!atlas.open||!ready)return;
 const w=lens.width,h=lens.height,size=Math.max(w,h),r=Math.min(w,h)*.245;
 const x=point[0]*w,y=point[1]*h,z=+zoom.value,ox=(w-size)/2,oy=(h-size)/2;
 const img=slides[index];
 g.drawImage(img,ox,oy,size,size);
 g.fillStyle='rgba(0,0,0,.22)';g.fillRect(0,0,w,h);
 g.save();g.beginPath();g.arc(x,y,r,0,2*Math.PI);g.clip();
 if(!filtered[mode]){
 try{filtered[mode]=filterImage(img,mode)}
 catch{filtered[mode]=img;$('#hint').textContent='Use the offline HTML or local server for filters';$('#hint').hidden=false}
 }
 g.drawImage(filtered[mode],x+(ox-x)*z,y+(oy-y)*z,size*z,size*z);
 g.restore();g.strokeStyle='#fff';g.lineWidth=1.6;g.stroke();
 for(let i=0;i<32;i++){
 const t=i*Math.PI/16,cs=Math.cos(t),sn=Math.sin(t),s=r+(i%4?9:17);
 g.beginPath();g.moveTo(x+(r+4)*cs,y+(r+4)*sn);g.lineTo(x+s*cs,y+s*sn);g.stroke();
 }
}
function resizeLens(){
 const scale=Math.min(2,devicePixelRatio||1);
 lens.width=lens.clientWidth*scale;lens.height=lens.clientHeight*scale;draw();
}
new ResizeObserver(resizeLens).observe(lens);
function loadPlate(){
 const p=plates[index],img=slides[index];
 ready=false;filtered=[img];point=[.5,.5];
 $('#specimen').textContent=p.name;$('#note').textContent=p.note;$('#figure').textContent='Figure 0'+(index+1)+' / 03';
 $('#hint').hidden=false;$('#hint').textContent='Loading illustration…';
 resizeLens();
 img.decode().then(()=>{
 if(img!==slides[index])return;
 ready=true;$('#hint').textContent='Move or drag to inspect';draw();
 }).catch(()=>{$('#hint').textContent='Image unavailable. Try another figure.'});
}
function openAtlas(){atlas.showModal();loadPlate()}
$('#inspect').onclick=$('.caption').onclick=openAtlas;
all('.plate,.viewer').forEach(b=>b.onclick=()=>{select(1);openAtlas()});
function displayMode(i){mode=i;modes.forEach((b,j)=>b.setAttribute('aria-pressed',i===j));draw()}
modes.forEach((b,i)=>b.onclick=()=>displayMode(i));displayMode(0);
zoom.oninput=()=>{$('#level').textContent=zoom.value+'×';draw()};
function move(x,y){
 $('#hint').hidden=true;
 point=[x,y].map(v=>Math.min(1,Math.max(0,v)));draw();
}
lens.onpointerdown=e=>{lens.setPointerCapture(e.pointerId);lens.onpointermove(e)};
lens.onpointermove=e=>{
 const box=lens.getBoundingClientRect();
 move((e.clientX-box.left)/box.width,(e.clientY-box.top)/box.height);
};
lens.onkeydown=e=>{
 const delta={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]}[e.key];
 if(delta){e.preventDefault();move(point[0]+delta[0]*.04,point[1]+delta[1]*.04)}
};
