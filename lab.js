'use strict';
const $=s=>document.querySelector(s), all=s=>[...document.querySelectorAll(s)];
const slides=all('#slides img');
const plates=[
 {name:'Keratinocytes',color:'#ff774f'},
 {name:'Melanocyte',color:'#ffba56'},
 {name:'Collagen fibers',color:'#f7a3aa'}
];
const models=[
 {name:'DermLab Embed',task:'Image embeddings',question:'Which images share visual features?',input:'One RGB image',output:'A vector of image features',use:'Compare images by the distance between their vectors. A retrieval study could test whether similar textures stay close across different cameras.',test:'Hold out entire patients and devices. Compare the nearest matches with and without borders, rulers and lighting changes.'},
 {name:'DermLab Trace',task:'Segmentation',question:'Where does a region begin and end?',input:'One image with an optional point prompt',output:'A pixel mask aligned with the input',use:'Outline a region of interest for review by an annotator. Compare its boundary with outlines drawn independently by several readers.',test:'Measure boundary error separately for faint edges, hair occlusion and low contrast. Keep disagreements between readers visible.'},
 {name:'DermLab Align',task:'Image–text retrieval',question:'Can a phrase retrieve a visual pattern?',input:'A text description and a collection of images',output:'A ranked list of images with similarity scores',use:'Search an image archive using descriptions such as “fine parallel lines.” Compare the results for several ways of describing the same pattern.',test:'Test synonyms and negation. Check whether the rankings change across image sources, skin tones and acquisition conditions.'}
];
const arrow='<svg aria-hidden="true"><use href="#out"/></svg>';
const drawer=$('#drawer'), menu=$('nav');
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
drawer.querySelector('.close').onclick=()=>drawer.close();
drawer.onclick=e=>{if(e.target===drawer && e.clientX<drawer.getBoundingClientRect().left)drawer.close()};
function nav(open){menu.classList.toggle('open',open);$('#hamburger').setAttribute('aria-expanded',open)}
$('#hamburger').onclick=()=>nav(!menu.classList.contains('open'));
document.addEventListener('click',e=>{if(!e.target.closest('#hamburger'))nav(false)});
document.addEventListener('keydown',e=>{
 if(e.key==='Escape'&&menu.classList.contains('open')){nav(false);$('#hamburger').focus()}
});
let index=0;

function select(i){
 index=(i+plates.length)%plates.length;
 const p=plates[index];
 slides.forEach((s,n)=>{s.classList.toggle('active',n===index);s.setAttribute('aria-hidden',n!==index)});
 document.documentElement.style.setProperty('--accent',p.color);
 $('#num').textContent='0'+(index+1);
 $('.counter i').style.transform='translateX('+index*100+'%)';
 $('.caption').textContent=p.name;
}
all('.prev,.next').forEach(b=>b.onclick=()=>select(index+(b.matches('.next')?1:-1)));
let start;
$('.scene').addEventListener('touchstart',e=>start=e.touches[0],{passive:true});
$('.scene').addEventListener('touchend',e=>{
 const dx=e.changedTouches[0].clientX-start.clientX,dy=e.changedTouches[0].clientY-start.clientY;
 if(Math.abs(dx)>55&&Math.abs(dx)>Math.abs(dy)*1.5)select(index-Math.sign(dx));
});
select(0);
