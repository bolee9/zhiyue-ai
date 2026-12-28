// zhiyue-admin: 远程配置后台（免编译加内容）
// Bindings: ADMIN_KV (KV namespace), ADMIN_TOKEN (secret_text)
// GET /config.json 公开只读；/admin 后台网页；/api/config 令牌保护读写。

const CONFIG_KEY = "config";
const EMPTY = {
  version: 1, updatedAt: "",
  podcastRecommendations: [], sourceRecommendations: [], announcements: [],
  bookRecommendations: [], featureFlags: {},
  modelPresets: { ai: [], tts: [] },
  appUpdate: { latestVersion: "", downloadUrl: "", notes: "" },
  defaults: { voice: "", speed: 0, theme: "" },
  hotWords: [], hotCategories: [],
};

async function loadConfig(env) {
  try {
    const raw = await env.ADMIN_KV.get(CONFIG_KEY);
    if (!raw) return { ...EMPTY };
    return { ...EMPTY, ...JSON.parse(raw) };
  } catch { return { ...EMPTY }; }
}

function authed(req, env) {
  const expected = env.ADMIN_TOKEN || "";
  if (!expected) return false;
  const auth = req.headers.get("Authorization") || "";
  const bearer = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  return bearer === expected || (req.headers.get("X-Admin-Token") || "") === expected;
}

const ADMIN_HTML = `<!DOCTYPE html>
<html lang="zh-Hans"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>知阅 AI 后台管理</title>
<style>
body{font-family:-apple-system,"PingFang SC",sans-serif;background:#F7F3EA;color:#26221C;margin:0;padding:16px}
h1{font-size:22px}h2{font-size:17px;margin:28px 0 8px;color:#1A3C34}
.card{background:#fff;border:1px solid #E9E2D2;border-radius:14px;padding:14px;margin-bottom:12px}
input,textarea,select{width:100%;box-sizing:border-box;padding:10px;border:1px solid #E9E2D2;
border-radius:10px;font-size:15px;margin:4px 0;background:#FFFDF7}
button{background:#1A3C34;color:#fff;border:0;border-radius:10px;padding:11px 18px;font-size:15px}
button.ghost{background:#E3EDE7;color:#1A3C34}button.del{background:#B3402E;padding:8px 12px;font-size:13px}
.row{display:flex;gap:8px;align-items:center}.row>*{flex:1}.row>button{flex:0 0 auto}
.item{border-top:1px dashed #E9E2D2;padding-top:8px;margin-top:8px}
label{font-size:13px;color:#8A8378}.chk{display:flex;justify-content:space-between;align-items:center;
padding:9px 0;border-bottom:1px solid #F0EAD9;font-size:15px}
.chk input{width:22px;height:22px;flex:0 0 auto}
#toast{position:fixed;left:50%;bottom:28px;transform:translateX(-50%);background:#1A3C34;color:#fff;
padding:10px 20px;border-radius:20px;display:none;z-index:9}
.hint{font-size:13px;color:#8A8378;line-height:1.6}
#savebar{position:sticky;bottom:0;background:#F7F3EA;padding:12px 0}
#savebar button{width:100%;font-size:17px;padding:14px}
</style></head><body>
<h1>知阅 AI 后台管理</h1>
<div id="login" class="card">
  <label>管理令牌</label>
  <input id="token" type="password" placeholder="粘贴管理令牌" autocomplete="current-password">
  <button onclick="login()" style="width:100%;margin-top:8px">登录</button>
  <p class="hint">令牌只保存在本机浏览器。保存后 App 下次启动拉取即生效，无需重新编译。</p>
</div>
<div id="app" style="display:none"></div>
<div id="savebar" style="display:none"><button onclick="save()">保存全部配置（立即生效）</button></div>
<div id="toast"></div>
<script>
let cfg=null, token=localStorage.getItem('zhiyue_admin_token')||'';
const FLAGS=[['brain','脑洞版入口'],['brainChat','人物聊天'],['brainScene','场景氛围'],
['brainGraph','人物关系图谱'],['brainRewrite','结局改写'],['brainDebate','辩论模式'],
['brainReport','年度阅读报告'],['discoverPodcastRec','发现页书源推荐区'],
['discoverBookRec','发现页推荐书单区'],['discoverHotWords','发现页搜索热词'],
['podcastRecommendations','播客页后台推荐区'],['announcements','公告横幅']];
const LISTS=[
 ['podcastRecommendations','播客推荐',[['name','名称'],['url','RSS 地址'],['coverUrl','封面链接（可选）']]],
 ['sourceRecommendations','书源推荐',[['name','名称'],['url','OPDS 地址'],['kind','类型 opds/rest/web（可选）']]],
 ['announcements','公告横幅',[['title','标题'],['content','内容'],['link','链接（可选）']]],
 ['bookRecommendations','推荐书单',[['title','书名'],['author','作者'],['coverUrl','封面链接'],['link','下载或书源链接']]],
];
function toast(t){const e=document.getElementById('toast');e.textContent=t;e.style.display='block';
 setTimeout(()=>e.style.display='none',2200)}
function esc(s){return String(s??'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/"/g,'&quot;')}
async function login(){
  token=document.getElementById('token').value.trim()||token;
  const r=await fetch('/api/config',{headers:{Authorization:'Bearer '+token}});
  if(!r.ok){toast('令牌不对');return}
  localStorage.setItem('zhiyue_admin_token',token);
  cfg=await r.json(); render();
}
function listEditor(key,fields){
  const items=cfg[key]||[];
  let h=items.map((it,i)=>'<div class="item">'+fields.map(([f,label])=>
    '<input placeholder="'+label+'" value="'+esc(it[f])+'" oninput="cfg.'+key+'['+i+'].'+f+'=this.value">'
  ).join('')+'<button class="del" onclick="delItem(\\''+key+'\\','+i+')">删除</button></div>').join('');
  return h+'<button class="ghost" onclick="addItem(\\''+key+'\\')" style="margin-top:10px">+ 添加一条</button>';
}
function addItem(key){cfg[key]=cfg[key]||[];cfg[key].push({id:'item-'+Date.now()});render()}
function delItem(key,i){cfg[key].splice(i,1);render()}
function presetEditor(kind,label){
  const items=(cfg.modelPresets&&cfg.modelPresets[kind])||[];
  let h=items.map((it,i)=>'<div class="item">'+
   '<input placeholder="平台名" value="'+esc(it.name)+'" oninput="cfg.modelPresets.'+kind+'['+i+'].name=this.value">'+
   '<input placeholder="API 地址" value="'+esc(it.baseUrl)+'" oninput="cfg.modelPresets.'+kind+'['+i+'].baseUrl=this.value">'+
   '<textarea placeholder="模型列表，每行一个" rows="3" oninput="cfg.modelPresets.'+kind+'['+i+'].models=this.value.split(/\\n+/).map(s=>s.trim()).filter(Boolean)">'+
   esc((it.models||[]).join('\\n'))+'</textarea>'+
   '<button class="del" onclick="cfg.modelPresets.'+kind+'.splice('+i+',1);render()">删除</button></div>').join('');
  return '<h2>'+label+'</h2><div class="card">'+h+
   '<button class="ghost" onclick="cfg.modelPresets.'+kind+'.push({name:\\'\\',baseUrl:\\'\\',models:[]});render()" style="margin-top:10px">+ 添加平台</button>'+
   '<p class="hint">用户仍自填 Key，后台只下发平台/地址/模型清单供下拉选择。</p></div>';
}
function render(){
  document.getElementById('login').style.display='none';
  document.getElementById('app').style.display='block';
  document.getElementById('savebar').style.display='block';
  cfg.featureFlags=cfg.featureFlags||{};cfg.modelPresets=cfg.modelPresets||{ai:[],tts:[]};
  cfg.appUpdate=cfg.appUpdate||{};cfg.defaults=cfg.defaults||{};
  let h='';
  for(const [key,title,fields] of LISTS)
    h+='<h2>'+title+'</h2><div class="card">'+listEditor(key,fields)+'</div>';
  h+='<h2>功能开关</h2><div class="card">'+FLAGS.map(([k,label])=>
    '<div class="chk"><span>'+label+'</span><input type="checkbox" '+
    (cfg.featureFlags[k]!==false?'checked':'')+
    ' onchange="cfg.featureFlags.'+k+'=this.checked"></div>').join('')+
    '<p class="hint">关掉后 App 对应模块/区块隐藏（用户自己的开关不受影响，恢复开启即回来）。</p></div>';
  h+=presetEditor('ai','AI 模型预设')+presetEditor('tts','TTS 模型预设');
  h+='<h2>版本更新提示</h2><div class="card">'+
   '<input placeholder="最新版本号，如 0.5.4" value="'+esc(cfg.appUpdate.latestVersion)+'" oninput="cfg.appUpdate.latestVersion=this.value">'+
   '<input placeholder="下载链接" value="'+esc(cfg.appUpdate.downloadUrl)+'" oninput="cfg.appUpdate.downloadUrl=this.value">'+
   '<textarea placeholder="更新说明" rows="3" oninput="cfg.appUpdate.notes=this.value">'+esc(cfg.appUpdate.notes)+'</textarea></div>';
  h+='<h2>默认设置下发</h2><div class="card">'+
   '<input placeholder="默认音色，如 zh-CN-XiaoxiaoNeural" value="'+esc(cfg.defaults.voice)+'" oninput="cfg.defaults.voice=this.value">'+
   '<input placeholder="默认语速，如 1.25（0=不下发）" type="number" step="0.05" value="'+esc(cfg.defaults.speed||'')+'" oninput="cfg.defaults.speed=parseFloat(this.value)||0">'+
   '<select onchange="cfg.defaults.theme=this.value">'+
   [['','不下发主题'],['paper','米白'],['eye','护眼'],['night','夜间']].map(([v,l])=>
     '<option value="'+v+'"'+(cfg.defaults.theme===v?' selected':'')+'>'+l+'</option>').join('')+
   '</select><p class="hint">仅新装或用户未改过对应项时生效，不覆盖用户设置。</p></div>';
  h+='<h2>搜索热词 / 热门分类</h2><div class="card">'+
   '<label>热词（逗号分隔）</label><input value="'+esc((cfg.hotWords||[]).join(','))+'" oninput="cfg.hotWords=this.value.split(/[,，]/).map(s=>s.trim()).filter(Boolean)">'+
   '<label>热门分类（逗号分隔）</label><input value="'+esc((cfg.hotCategories||[]).join(','))+'" oninput="cfg.hotCategories=this.value.split(/[,，]/).map(s=>s.trim()).filter(Boolean)"></div>';
  document.getElementById('app').innerHTML=h;
}
async function save(){
  const r=await fetch('/api/config',{method:'PUT',
    headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
    body:JSON.stringify(cfg)});
  if(!r.ok){toast('保存失败 '+r.status);return}
  cfg=await r.json(); toast('已保存，立即生效');
}
if(token){document.getElementById('token').value=token;login()}
</script></body></html>`;

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const path = url.pathname;

    if (path === "/health") return Response.json({ ok: true, service: "zhiyue-admin" });

    if (path === "/config.json" && req.method === "GET") {
      const cfg = await loadConfig(env);
      return Response.json(cfg, {
        headers: { "Cache-Control": "public, max-age=60" },
      });
    }

    if (path === "/admin" || path === "/admin/") {
      return new Response(ADMIN_HTML, {
        headers: { "Content-Type": "text/html; charset=utf-8" },
      });
    }

    if (path === "/api/config") {
      if (!authed(req, env)) return Response.json({ error: "unauthorized" }, { status: 401 });
      if (req.method === "GET") return Response.json(await loadConfig(env));
      if (req.method === "PUT" || req.method === "POST") {
        let body;
        try { body = await req.json(); } catch {
          return Response.json({ error: "invalid json" }, { status: 400 });
        }
        if (!body || typeof body !== "object" || Array.isArray(body)) {
          return Response.json({ error: "config must be object" }, { status: 400 });
        }
        const cfg = { ...EMPTY, ...body, updatedAt: new Date().toISOString() };
        await env.ADMIN_KV.put(CONFIG_KEY, JSON.stringify(cfg));
        return Response.json(cfg);
      }
      return Response.json({ error: "method not allowed" }, { status: 405 });
    }

    return new Response("not found", { status: 404 });
  },
};
