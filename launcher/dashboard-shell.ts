export const escape = (value: string) =>
  value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

const style = `:root{color-scheme:light dark;--amber:#ffb52e;--ink:#17191d;--page:light-dark(#f7f6f3,#212429);
--card:light-dark(#fff,#2b2f36);--text:light-dark(#17191d,#eceef1);--muted:light-dark(#595959,#b0b0b0);--line:light-dark(#bbb,#666);--control:light-dark(#757575,#999);
--link:light-dark(#855300,#ffc65c);--alert:#ff6b5e;--good:light-dark(#2e8b3d,#66bb6a);--bad:light-dark(#b3261e,#ff8a80);
--edge:clamp(1.25rem,3vw,4rem);--mono:ui-monospace,'SF Mono',Menlo,Consolas,monospace}
*{box-sizing:border-box}
body{margin:0;background:var(--page);color:var(--text);font:.9375rem/1.5 system-ui,sans-serif}
header{--edge-colour:var(--amber);position:relative;display:flex;flex-wrap:wrap;gap:.5rem 3rem;align-items:end;justify-content:space-between;
margin-bottom:3.5rem;padding:1.5rem var(--edge) .5rem;background:var(--ink);color:#eceef1}
header.alert{--edge-colour:var(--alert)}
header::before,header::after{content:'';position:absolute;z-index:-1;inset:100% 0 auto;height:26px;
background:conic-gradient(from -40deg at bottom,var(--edge-colour) 80deg,#0000 0) 0 0/31px 18px repeat-x,
conic-gradient(from -35deg at bottom,var(--edge-colour) 70deg,#0000 0) 9px 0/53px 26px repeat-x}
header::after{--edge-colour:var(--ink);translate:0 -7px}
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
aside h2{margin-bottom:.75rem}h4{margin:.9rem 0 .2rem;font-size:.8125rem}
.state::before,.run.running summary::after,.run.failed summary::after{content:'';display:inline-block;width:.6em;height:.6em;border-radius:50%;background:var(--muted)}
.state::before{margin-right:.4em}.run summary::after{margin-left:.5em}
.running .state::before,.run.running summary::after{background:var(--good)}
.stuck .state::before,.run.failed summary::after{background:var(--bad)}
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

// Reloads the page, but not under an open menu or a text selection, and keeps each run as the reader left it.
export const script = (seconds: number) => `<script>
const menu = () => document.querySelector('.menu[open]');
for (const run of document.querySelectorAll('.run')) {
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
