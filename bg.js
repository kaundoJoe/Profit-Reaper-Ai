(function(){const c=document.getElementById('bg'),x=c.getContext('2d');let W,H,items=[];
const S=['0','1','2','3','4','5','6','7','8','9','$','%','+','-','.','1.0852','2650.4','BUY','SELL','▲','▼','+12.4%','-3.1%','TP','SL','BOS','FVG','OB','HH','LL'];
function rs(){W=c.width=innerWidth;H=c.height=innerHeight;items=[];const n=Math.floor(W*H/9000);for(let i=0;i<n;i++)items.push({x:Math.random()*W,y:Math.random()*H,s:Math.random()*14+10,v:Math.random()*.25+.05,t:S[Math.floor(Math.random()*S.length)],a:Math.random()*.05+.03})}
function d(){x.clearRect(0,0,W,H);for(const i of items){x.font=i.s+'px monospace';x.fillStyle='rgba(0,255,102,'+i.a+')';x.fillText(i.t,i.x,i.y);i.y-=i.v;if(i.y<-20){i.y=H+20;i.x=Math.random()*W}}requestAnimationFrame(d)}
addEventListener('resize',rs);rs();d()})();
