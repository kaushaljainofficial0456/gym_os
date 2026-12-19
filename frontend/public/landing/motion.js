(()=>{
const d=document;d.documentElement.classList.add('js');
const rm=matchMedia('(prefers-reduced-motion: reduce)').matches;
const io='IntersectionObserver' in window;

/* Loading shimmer */
d.querySelectorAll('.win img,.ph img').forEach(img=>{
  if(img.complete&&img.naturalWidth)return;
  const box=img.closest('.win,.ph');box.classList.add('shim');
  const done=()=>box.classList.remove('shim');
  img.addEventListener('load',done,{once:true});img.addEventListener('error',done,{once:true});
});

/* Scroll reveal: CSS scroll-driven where supported, this fallback elsewhere */
const cssReveal=window.CSS&&CSS.supports&&CSS.supports('animation-timeline:view()');
const rvSel='.roles li,.stats li,.feat__txt,.feat figure,.sec .head2,.phones figure,.trio>div,.bento>li,.minis>li,.card,.faq details,.close__in';
if(io&&!rm&&!cssReveal){
  const ob=new IntersectionObserver(es=>es.forEach(e=>{if(e.isIntersecting){e.target.classList.add('in');ob.unobserve(e.target)}}),{rootMargin:'0px 0px -8% 0px',threshold:.12});
  d.querySelectorAll(rvSel).forEach(el=>{
    const sib=[...el.parentElement.children].filter(c=>c.matches(rvSel));
    const i=sib.indexOf(el);if(i>0)el.style.transitionDelay=Math.min(i,5)*90+'ms';
    el.classList.add('rv');ob.observe(el);
  });
}

/* Count-up numbers */
const nums=d.querySelectorAll('.cnt');
if(io&&!rm){
  nums.forEach(n=>{n.textContent='0'+(n.dataset.suffix||'')});
  const ob2=new IntersectionObserver(es=>es.forEach(e=>{
    if(!e.isIntersecting)return;ob2.unobserve(e.target);
    const el=e.target,to=+el.dataset.to,suf=el.dataset.suffix||'',t0=performance.now(),dur=1500;
    const step=t=>{const p=Math.min((t-t0)/dur,1);el.textContent=Math.round(to*(1-Math.pow(1-p,3)))+suf;if(p<1)requestAnimationFrame(step)};
    requestAnimationFrame(step);
  }),{threshold:.6});
  nums.forEach(n=>ob2.observe(n));
}

/* Sliding tabs */
const tabs=d.querySelector('.tabs');
if(tabs){
  const btns=[...tabs.querySelectorAll('[role=tab]')],ind=tabs.querySelector('.tabs__ind'),img=d.getElementById('stageImg'),cap=d.getElementById('stageCap');
  btns.forEach(b=>{const p=new Image();p.src=b.dataset.src});
  const move=b=>{ind.style.width=b.offsetWidth+'px';ind.style.transform='translateX('+b.offsetLeft+'px)'};
  const sel=(b,focus)=>{
    btns.forEach(x=>{const on=x===b;x.setAttribute('aria-selected',on);x.tabIndex=on?0:-1});
    move(b);if(focus)b.focus();
    if(img.getAttribute('src')===b.dataset.src)return;
    img.style.opacity=0;
    setTimeout(()=>{img.src=b.dataset.src;img.alt=b.dataset.alt;cap.textContent=b.dataset.cap;img.style.opacity=1},rm?0:240);
  };
  btns.forEach((b,i)=>{
    b.addEventListener('click',()=>sel(b));
    b.addEventListener('keydown',e=>{const k=e.key==='ArrowRight'?1:e.key==='ArrowLeft'?-1:0;if(k){e.preventDefault();sel(btns[(i+k+btns.length)%btns.length],true)}});
  });
  const init=()=>move(btns.find(b=>b.getAttribute('aria-selected')==='true'));
  init();addEventListener('resize',init);if(d.fonts)d.fonts.ready.then(init);
}

/* Sticky Book bar */
const bar=d.getElementById('bookbar');
if(io){
  let pastHero=false;const near=new Set();
  const upd=()=>{const on=pastHero&&!near.size;bar.classList.toggle('on',on);bar.setAttribute('aria-hidden',!on);bar.querySelector('a').tabIndex=on?0:-1};
  new IntersectionObserver(([e])=>{pastHero=!e.isIntersecting&&e.boundingClientRect.top<0;upd()}).observe(d.querySelector('.hero'));
  const ob3=new IntersectionObserver(es=>{es.forEach(e=>{e.isIntersecting?near.add(e.target):near.delete(e.target)});upd()});
  ob3.observe(d.querySelector('.close'));ob3.observe(d.querySelector('footer'));
}

/* Basket fly */
const picked=new Set(),counts=d.querySelectorAll('.count'),pickedOut=d.getElementById('picked');
const paint=()=>{
  counts.forEach(c=>{c.textContent=picked.size;c.hidden=!picked.size});
  pickedOut.textContent=picked.size?'Your demo will cover: '+[...picked].join(', ')+'.':'Tip: tap Add to demo on any role above, and we will cover it first.';
};
const target=()=>bar.classList.contains('on')?bar.querySelector('.btn'):d.querySelector('.nav__cta .btn--solid');
const fly=from=>{
  const t=target(),a=from.getBoundingClientRect(),z=t.getBoundingClientRect();
  const dot=d.createElement('span');dot.className='fly';
  dot.style.left=(a.left+a.width/2-7)+'px';dot.style.top=(a.top+a.height/2-7)+'px';d.body.appendChild(dot);
  const dx=z.left+z.width/2-(a.left+a.width/2),dy=z.top+z.height/2-(a.top+a.height/2);
  const an=dot.animate([
    {transform:'translate(0,0) scale(1)',opacity:1},
    {transform:'translate('+dx*.45+'px,'+(Math.min(dy,0)*.5-110)+'px) scale(1.35)',opacity:1,offset:.5},
    {transform:'translate('+dx+'px,'+dy+'px) scale(.35)',opacity:.7}
  ],{duration:780,easing:'cubic-bezier(.5,0,.5,1)'});
  an.onfinish=()=>{dot.remove();paint();t.classList.remove('bump');void t.offsetWidth;t.classList.add('bump')};
};
d.querySelectorAll('.pick').forEach(b=>b.addEventListener('click',()=>{
  const k=b.dataset.pick,on=!picked.has(k);
  on?picked.add(k):picked.delete(k);
  b.setAttribute('aria-pressed',on);
  b.querySelector('.pl').textContent=on?'Added':'Add to demo';
  b.querySelector('.ic').textContent=on?'\u2713':'+';
  if(on&&!rm&&Element.prototype.animate)fly(b);else paint();
}));

/* Instant form tick + Send to sent */
const form=d.getElementById('bookform'),note=d.getElementById('formnote');
const rules={
  fName:v=>v.trim().length>=2,
  fGym:v=>v.trim().length>=2,
  fEmail:v=>/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v.trim()),
  fCity:v=>v.trim().length>=2,
  fPhone:v=>/^(\+?91)?[6-9]\d{9}$/.test(v.replace(/[\s-]/g,''))
};
const check=id=>{const i=d.getElementById(id),f=i.closest('.field'),ok=rules[id](i.value);f.classList.toggle('ok',ok);if(ok)f.classList.remove('bad');return ok};
Object.keys(rules).forEach(id=>{
  const i=d.getElementById(id);
  i.addEventListener('input',()=>check(id));
  i.addEventListener('blur',()=>{if(!check(id)&&i.value!=='')i.closest('.field').classList.add('bad')});
});
form.addEventListener('submit',e=>{
  e.preventDefault();
  const send=form.querySelector('.send');
  if(send.classList.contains('is-sending')||send.classList.contains('is-sent'))return;
  const bad=Object.keys(rules).filter(id=>!check(id));
  if(bad.length){bad.forEach(id=>d.getElementById(id).closest('.field').classList.add('bad'));d.getElementById(bad[0]).focus();return}
  const v=id=>d.getElementById(id).value.trim();
  send.classList.add('is-sending');send.setAttribute('aria-busy','true');note.textContent='';
  const payload={
    ownerName:v('fName'),gymName:v('fGym'),email:v('fEmail'),phone:v('fPhone'),city:v('fCity'),
    ...(picked.size?{message:'Wants to see in the demo: '+[...picked].join(', ')+'.'}:{})
  };
  const t0=performance.now();
  fetch('/api/demo/request',{method:'POST',headers:{'Content-Type':'application/json'},credentials:'same-origin',body:JSON.stringify(payload)})
    .then(res=>{if(!res.ok)throw res.status;})
    .then(()=>{
      // Keep the spinner up for a beat so Sent never flashes past.
      setTimeout(()=>{
        send.classList.remove('is-sending');send.classList.add('is-sent');send.removeAttribute('aria-busy');
        send.querySelector('.lbl').innerHTML='<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 8.5l3 3 7-7"/></svg>Sent';
        note.textContent='Thanks, your request is with the Barbell team. You will get your demo link shortly.';
        form.querySelectorAll('input').forEach(i=>{i.readOnly=true});
      },rm?0:Math.max(0,700-(performance.now()-t0)));
    })
    .catch(code=>{
      send.classList.remove('is-sending');send.removeAttribute('aria-busy');
      note.textContent=code===429
        ?'Too many requests from this network. Please try again in an hour, or email us.'
        :code===400
          ?'Please check your details and try again.'
          :'Could not send your request. Please try again, or email us.';
    });
});
})();
