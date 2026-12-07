// Test helpers: simulate what real tags send, without loading real tags.
// The test harness intercepts every external request, so nothing leaves the machine.
window.dataLayer = window.dataLayer || [];
function gtag(){ dataLayer.push(arguments); }
function qp(name){ return new URLSearchParams(location.search).get(name); }
function hit(url){ new Image().src = url; }
function loadScript(src){ var s=document.createElement('script'); s.src=src; document.head.appendChild(s); }
function ga4(tid, en, extra){ hit('https://region1.google-analytics.com/g/collect?v=2&tid='+tid+'&en='+en+(extra||'')); }
function ga4Batch(tid, events, extra){
  fetch('https://region1.google-analytics.com/g/collect?v=2&tid='+tid+(extra||''), {method:'POST', body: events.map(function(e){return 'en='+e;}).join('\n')});
}
function gtm(id){ loadScript('https://www.googletagmanager.com/gtm.js?id='+id); }
function conversionLinker(){ var g=qp('gclid'); if(g) document.cookie='_gcl_aw=GCL.1700000000.'+g+'; path=/'; }
function adsRemarketing(acct){ hit('https://googleads.g.doubleclick.net/pagead/viewthroughconversion/'+acct+'/?random=1'); }
function metaPixel(id, ev, eid){
  loadScript('https://connect.facebook.net/en_US/fbevents.js');
  hit('https://www.facebook.com/tr/?id='+id+'&ev='+ev+(eid?'&eid='+eid:'')+'&ts='+Date.now()+Math.random());
}
function metaSetFbc(){ var f=qp('fbclid'); if(f) document.cookie='_fbc=fb.1.1700000000.'+f+'; path=/'; }
// Google Ads cookieless ping, sent when ad_storage is denied.
function adsPing(acct, extra){ hit('https://pagead2.googlesyndication.com/ccm/collect?en=page_view&tid=AW-'+acct+(extra||'')); }
// Google Ads conversion tag with a conversion label.
function adsConversion(acct, label){ hit('https://www.googleadservices.com/pagead/conversion/'+acct+'/?label='+label+'&random=1'); }
// Conversion Linker for iOS click IDs: gbraid in _gcl_ag, wbraid in _gcl_gb.
function braidLinker(){
  var gb=qp('gbraid'); if(gb) document.cookie='_gcl_ag=2.1.k1$i1700000000$u'+gb+'; path=/';
  var wb=qp('wbraid'); if(wb) document.cookie='_gcl_gb=2.1.k1$i1700000000$u'+wb+'; path=/';
}
// Cross-domain linking: like Google's linker, add _gl to a link when it is pressed.
function crossDomainLinker(){
  document.addEventListener('mousedown', function(e){
    var a = e.target.closest && e.target.closest('a'); if(!a || a.href.indexOf('_gl=')>-1) return;
    a.href += (a.href.indexOf('?')>-1?'&':'?')+'_gl=1*abc123*_gcl_aw*R0NMLjE3MDA.';
  }, true);
}
