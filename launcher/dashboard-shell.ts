export const escape = (value: string) =>
  value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

export const hiddenToken = (token: string) => `<input type="hidden" name="token" value="${escape(token)}">`;

const style = `:root{color-scheme:light dark;--amber:#ffb52e;--ink:#17191d;--page:light-dark(#f7f6f3,#212429);
--card:light-dark(#fff,#2b2f36);--text:light-dark(#17191d,#eceef1);--muted:light-dark(#595959,#b0b0b0);--line:light-dark(#bbb,#666);--control:light-dark(#757575,#999);
--link:light-dark(#855300,#ffc65c);--alert:#ff6b5e;--good:light-dark(#0b6bb5,#6cb8f5);--bad:light-dark(#b3261e,#ff8a80);
--edge:clamp(1.25rem,3vw,4rem);--mono:ui-monospace,'SF Mono',Menlo,Consolas,monospace}
*{box-sizing:border-box}
body{margin:0;background:var(--page);color:var(--text);font:.9375rem/1.5 system-ui,sans-serif}
header{display:flex;flex-wrap:wrap;gap:.5rem 3rem;align-items:end;justify-content:space-between;
margin-bottom:2rem;padding:1.25rem var(--edge);border-bottom:5px solid var(--amber);background:var(--ink);color:#eceef1}
header{position:relative}
.alert,article.stuck{--cut:62%;--piece:var(--bad);--thick:4px;border-color:#0000;background-clip:padding-box}
header.alert{--piece:var(--alert);--thick:6px;border-bottom-width:6px}
.alert::before,.alert::after,article.stuck::before,article.stuck::after{content:'';position:absolute;height:var(--thick);background:var(--piece)}
.alert::before,article.stuck::before{left:0;width:var(--cut);clip-path:polygon(0 0,100% 0,calc(100% - 10px) 100%,0 100%)}
.alert::after,article.stuck::after{left:calc(var(--cut) + 14px);right:0;clip-path:polygon(10px 0,100% 0,100% 100%,0 100%)}
.alert::before{top:100%}.alert::after{top:calc(100% + 6px)}
article.stuck::before{top:-4px}article.stuck::after{top:2px}
h1,h2,h3{margin:0;font-weight:800;line-height:1;letter-spacing:-.03em}
h1{font-size:2.25rem;color:var(--amber)}h2{font-size:1.5rem}h3{font-size:1.125rem;line-height:1.3}
header p{margin:.5rem 0 0}.headline{font-size:1.125rem;font-weight:600}.parts{font-size:.8125rem}
a{color:var(--link);text-underline-offset:.15em}a:hover{text-decoration-thickness:.16em}
:focus-visible{outline:3px solid currentColor;outline-offset:3px}
small{font-size:.8125rem;color:var(--muted)}code,pre{font-family:var(--mono);font-size:.8125rem}
main{padding:0 var(--edge) 3rem}.board{display:grid;gap:3rem;align-items:start}
@media(width>=70rem){.board{grid-template-columns:minmax(0,1fr) 19rem}}
section+section{margin-top:2.25rem}.repo{display:flex;flex-wrap:wrap;gap:.5rem 1rem;align-items:center}
.cards{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,22rem),1fr));gap:1rem;align-items:start}
.cards:not(:empty){margin-top:.75rem}
article{position:relative;display:grid;grid-template-columns:1fr auto;gap:.4rem 1rem;align-items:center;padding:.9rem 1rem 1rem;
border-top:4px solid var(--line);background:var(--card)}
article>*{grid-column:1/-1;min-width:0;overflow-wrap:anywhere}article>h3{grid-column:1}article>.actions{grid-column:2}
.running{border-color:var(--good)}.stuck{border-color:var(--bad)}
.actions{display:flex;gap:.4rem}
.menu>summary{padding:.2rem .6rem;border:2px solid var(--control);border-radius:.2rem;font-size:.8125rem;font-weight:600;list-style:none}
.menu>summary::-webkit-details-marker{display:none}.menu>summary::after{content:' ▾'}
.menu>summary:hover,.menu[open]>summary{border-color:currentColor}
.menu>div{position:absolute;z-index:1;top:3.25rem;right:1rem;width:min(21rem,100% - 2rem);padding:1rem;border:2px solid var(--control);
background:var(--card);box-shadow:0 .5rem 1.5rem #0005}
.menu form{display:flex;gap:.4rem;margin:0 0 .4rem}.menu input{flex:1;min-width:0}
aside h2{margin-bottom:.75rem}aside h2+*~h2{margin-top:2.25rem}dl{display:grid;align-items:baseline;grid-template-columns:auto 1fr;gap:.1rem .75rem;margin:0}dt{font-size:.8125rem}dd{margin:0;overflow-wrap:anywhere}h4{margin:.9rem 0 .2rem;font-size:.8125rem}
.state b{font-weight:inherit}.stuck .state b{padding:.05rem .5rem .1rem;border-radius:.2rem;background:var(--text);color:var(--card);font-weight:700}
.state b::before,.run.running summary::after,.run.failed summary::after{content:'';display:inline-block;width:.65em;height:.65em}
.state b::before{margin-right:.4em;background:linear-gradient(90deg,var(--muted) 35%,#0000 0 65%,var(--muted) 0)}.run summary::after{margin-left:.5em}
article.waiting{border-color:var(--amber)}.session b{font-size:.875rem}.session pre{margin-bottom:0}
.state .yours{margin-left:.35rem;padding:.05rem .5rem .1rem;border:2px solid var(--text);border-radius:.2rem;font-weight:700}
.running .state b:not(.yours)::before,.run.running summary::after{border-radius:50%;background:var(--good)}
.stuck .state b::before,.run.failed summary::after{background:currentColor;
clip-path:polygon(0 18%,18% 0,50% 32%,82% 0,100% 18%,68% 50%,100% 82%,82% 100%,50% 68%,18% 100%,0 82%,32% 50%)}
.run.failed summary{font-weight:700}
.state .yours::before{content:'❯';width:auto;height:auto;background:none}
.hosts{margin:.3rem 0 0;padding:0;list-style:none;font-size:.8125rem}.hosts form{display:flex;gap:.5rem;align-items:center;justify-content:space-between;margin:0 0 .3rem;white-space:normal}
.switch{display:flex;gap:.5rem;align-items:center;border-color:#0000;padding-inline:.3rem}
.switch::before{content:'';width:1.9rem;height:1.05rem;border:2px solid var(--control);border-radius:1rem;
background:radial-gradient(circle at .5rem 50%,var(--control) .28rem,#0000 .31rem)}
.switch[aria-checked=true]::before{border-color:var(--good);background:radial-gradient(circle at calc(100% - .5rem) 50%,var(--card) .28rem,var(--good) .31rem)}
form{margin:0;white-space:nowrap}
button,input{padding:.2rem .6rem;border:2px solid var(--control);border-radius:.2rem;background:none;color:inherit;font:inherit;font-size:.8125rem}
button{font-weight:600;cursor:pointer}button:hover{border-color:currentColor}
.ship{border-color:var(--amber);background:var(--amber);color:var(--ink)}.ship:focus-visible{outline-color:var(--text)}
.discard{color:var(--bad)}
summary{cursor:pointer}.run{padding:.5rem 0;border-top:1px solid var(--line)}
pre{margin:.5rem 0;padding:.75rem 1rem;border-left:5px solid var(--amber);background:var(--ink);color:#eceef1;
line-height:1.6;white-space:pre-wrap;overflow-wrap:anywhere}
.steps{margin:.5rem 0;padding:0;list-style:none}`;

// Reloads the page, but not under an open menu or a text selection, and keeps each block that folds as the reader left it.
export const script = (seconds: number) => `<script>
const menu = () => document.querySelector('.menu[open]');
for (const run of document.querySelectorAll('.run,.session,.refused')) {
  const kept = sessionStorage.getItem(run.id);
  if (kept) run.open = kept === 'open';
  run.querySelector('summary').addEventListener('click', () => sessionStorage.setItem(run.id, run.open ? 'closed' : 'open'));
}
addEventListener('click', ({ target }) => { if (!menu()?.contains(target)) menu()?.removeAttribute('open'); });
addEventListener('keydown', ({ key }) => {
  const open = menu();
  if (key !== 'Escape' || !open) return;
  open.open = false;
  open.querySelector('summary').focus();
});
setInterval(() => { if (!menu() && getSelection().isCollapsed) location.reload(); }, ${seconds * 1000});
</script>`;

export const head = (title: string) => '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">'
  + `<meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(title)}</title><style>${style}</style>`;
