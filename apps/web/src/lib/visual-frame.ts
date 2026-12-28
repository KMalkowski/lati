import kitCss from "../visual-kit/kit.css?raw";
import kitJs from "../visual-kit/kit.js?raw";
import probeJs from "../visual-kit/probe.js?raw";

/** Over file://, 'self' would match any file on disk, so the desktop gives the frame's page a scheme of its own. */
export const frameUrl = () => location.protocol === "file:" ? "lati-visual://frame/" : new URL("visual-frame.html", document.baseURI).href;

export const MAX_HEIGHT = 720;
const MIN_HEIGHT = 48;
/** More size changes than this in a second is a visual resizing itself in a loop, not content settling. */
export const MAX_RESIZES = 20;

export type FrameMessage =
  | { lati: "ready" | "loaded" | "error" | "beat" | "escape" }
  | { lati: "height"; height: number };

/** Everything a frame posts is untrusted: only these shapes get through. */
export function frameMessage(data: unknown): FrameMessage | null {
  if (!data || typeof data !== "object" || !("lati" in data)) return null;
  const kind = data.lati;
  if (kind === "ready" || kind === "loaded" || kind === "error" || kind === "beat" || kind === "escape") return { lati: kind };
  if (kind !== "height" || !("height" in data)) return null;
  const { height } = data;
  return typeof height === "number" && Number.isFinite(height) && height >= 0 ? { lati: "height", height: Math.ceil(height) } : null;
}

export const inlineHeight = (content: number) => Math.min(Math.max(content, MIN_HEIGHT), MAX_HEIGHT);

const TOKENS = [
  ...["canvas", "surface", "raised", "sunken", "line", "line-strong", "ink", "ink-2", "ink-3", "accent", "accent-hover", "accent-ink", "accent-soft",
    "known", "known-soft", "warn", "warn-soft", "danger", "parked", "parked-soft", ...Array.from({ length: 8 }, (_, i) => `topic-${i}`)].map((name) => `--color-${name}`),
  "--font-sans", "--font-mono", "--font-reading",
];

/** The app's colours and fonts as they are right now, light or dark. */
export function readTheme(): Record<string, string> {
  const style = getComputedStyle(document.documentElement);
  const vars: Record<string, string> = {};
  for (const name of TOKENS) {
    const value = style.getPropertyValue(name).trim();
    if (value && !/[<>{};]/.test(value)) vars[name] = value;
  }
  return vars;
}

const BASE = "*,*::before,*::after{box-sizing:border-box}html{overflow:hidden;color-scheme:light dark}" +
  "body{margin:0;font:14px/1.5 var(--font-sans);color:var(--color-ink);background:transparent;-webkit-font-smoothing:antialiased;overflow-wrap:anywhere}";

// Runs before the tutor's markup. It reports the content's height, applies the theme and keeps Esc and a heartbeat going to the app.
// Page rules don't cover WebRTC. The desktop removes it in every frame (preload.ts). In a browser this is best effort:
// it goes from this page, and nested frames, which would have it back, are taken out as soon as they are added.
const BRIDGE = `(function(){
var apply=Reflect.apply,names=Object.getOwnPropertyNames(window),FRAMES="iframe,frame,object,embed",WATCH={childList:true,subtree:true};
for(var i=0;i<names.length;i++)if(/^(webkit)?RTC/.test(names[i]))try{delete window[names[i]];}catch(e){}
var removeNode=Element.prototype.remove,findAll=Element.prototype.querySelectorAll,isMatch=Element.prototype.matches,attach=Element.prototype.attachShadow;
function strip(node){if(node.nodeType!==1)return;if(apply(isMatch,node,[FRAMES]))return apply(removeNode,node,[]);var found=apply(findAll,node,[FRAMES]);for(var j=0;j<found.length;j++)apply(removeNode,found[j],[]);}
var guard=new MutationObserver(function(records){for(var r=0;r<records.length;r++)for(var n=0;n<records[r].addedNodes.length;n++)strip(records[r].addedNodes[n]);});
guard.observe(document,WATCH);
Element.prototype.attachShadow=function(init){var shadow=apply(attach,this,[init]);guard.observe(shadow,WATCH);return shadow;};
var root=document.documentElement,last=-1,timer=0,loaded=false;
function send(kind,height){parent.postMessage(kind==="height"?{lati:kind,height:height}:{lati:kind},"*");}
function measure(){timer=0;var h=Math.ceil(root.getBoundingClientRect().height);if(h!==last){last=h;send("height",h);}}
function queue(){if(!timer)timer=setTimeout(measure,16);}
addEventListener("message",function(e){
var d=e.data;if(e.source!==parent||!d)return;
if(d.lati==="theme"&&d.vars)for(var k in d.vars)if(/^--[a-z0-9-]+$/.test(k))root.style.setProperty(k,String(d.vars[k]));
if(d.lati==="frame"){root.toggleAttribute("data-fullscreen",!!d.fullscreen);root.style.overflowY=d.scroll?"auto":"hidden";last=-1;queue();}
},true);
addEventListener("keydown",function(e){if(e.key==="Escape")send("escape");},true);
addEventListener("error",function(e){if(!loaded&&e.target===window)send("error");},true);
addEventListener("DOMContentLoaded",measure);
addEventListener("load",function(){measure();loaded=true;send("loaded");});
if(window.ResizeObserver)new ResizeObserver(queue).observe(root);
setInterval(function(){send("beat");},1000);
})();`;

// The kit is written to stand alone as a page. In the lesson the app already draws the panel, the title and the padding.
const EMBED = "html{background:transparent;overflow:hidden}body{display:block;min-height:0}" +
  ".k-fig{max-width:none;margin:0;padding:0}.k-title{display:none}.k-title+*{margin-top:0}" +
  ":root[data-fullscreen] body{display:grid;align-content:center;min-height:100vh}" +
  ":root[data-fullscreen] .k-fig{max-width:880px;margin:0 auto}";

/**
 * The whole page written into the frame: theme, base styles, the kit and the bridge first, then the tutor's markup as it came.
 * With `probe`, the page also tries its own controls and reports what broke (lib/visual-check.ts).
 */
export function frameDocument(html: string, theme: Record<string, string>, probe = false): string {
  const vars = Object.entries(theme).map(([name, value]) => `${name}:${value}`).join(";");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="color-scheme" content="light dark">` +
    `<style>:root{${vars}}${BASE}</style><style>${kitCss}</style><style>${EMBED}</style>` +
    `<script>${BRIDGE}</script><script>${kitJs}</script>${probe ? `<script>${probeJs}</script>` : ""}</head><body>${html}`;
}
