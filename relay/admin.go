package main

import (
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"net/http"
)

func (r *relay) adminCookie() string {
	sum := sha256.Sum256([]byte("tarn-admin:" + r.cfg.AdminKey))
	return hex.EncodeToString(sum[:])
}

func (r *relay) adminOK(req *http.Request) bool {
	cookie, err := req.Cookie("tarn_admin")
	if err != nil {
		return false
	}
	return subtle.ConstantTimeCompare([]byte(cookie.Value), []byte(r.adminCookie())) == 1
}

func securityHeaders(w http.ResponseWriter) {
	h := w.Header()
	h.Set("Cache-Control", "no-store")
	h.Set("X-Frame-Options", "DENY")
	h.Set("Referrer-Policy", "no-referrer")
	h.Set("Content-Security-Policy", "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; form-action 'self'; base-uri 'none'")
}

func (r *relay) adminPage(w http.ResponseWriter, req *http.Request) {
	securityHeaders(w)
	ip := ipKey(clientIP(req))
	if r.bans.isBanned(ip) {
		http.Error(w, "Слишком много попыток", http.StatusTooManyRequests)
		return
	}
	if key := req.URL.Query().Get("key"); key != "" {
		if subtle.ConstantTimeCompare([]byte(key), []byte(r.cfg.AdminKey)) != 1 {
			r.bans.strike(ip)
			http.Error(w, "Неверный ключ", http.StatusUnauthorized)
			return
		}
		http.SetCookie(w, &http.Cookie{Name: "tarn_admin", Value: r.adminCookie(), Path: "/admin", HttpOnly: true, Secure: true, SameSite: http.SameSiteStrictMode, MaxAge: 60 * 60 * 24 * 180})
		http.Redirect(w, req, "/admin", http.StatusSeeOther)
		return
	}
	if !r.adminOK(req) {
		http.Error(w, "Нужен ключ", http.StatusUnauthorized)
		return
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	_, _ = w.Write([]byte(adminHTML))
}

func (r *relay) adminAPI(w http.ResponseWriter, req *http.Request) {
	securityHeaders(w)
	if !r.adminOK(req) {
		http.Error(w, "Нужен ключ", http.StatusUnauthorized)
		return
	}
	rep := r.stats.report()
	rep.Version = version
	rep.Streams = r.inflight.Load()
	rep.Bans = r.bans.count()
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(rep)
}

func (r *relay) adminBlock(w http.ResponseWriter, req *http.Request) {
	securityHeaders(w)
	if req.Method != http.MethodPost || !r.adminOK(req) {
		http.Error(w, "Нельзя", http.StatusUnauthorized)
		return
	}
	if req.Header.Get("X-Tarn-Admin") != "1" {
		http.Error(w, "Нельзя", http.StatusForbidden)
		return
	}
	var body struct {
		Device  string `json:"device"`
		Blocked bool   `json:"blocked"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, req.Body, 4096)).Decode(&body); err != nil || !deviceRe.MatchString(body.Device) {
		http.Error(w, "Плохой запрос", http.StatusBadRequest)
		return
	}
	r.stats.setBlocked(body.Device, body.Blocked)
	r.stats.save()
	w.Header().Set("Content-Type", "application/json")
	_, _ = w.Write([]byte(`{"ok":true}`))
}

const adminHTML = `<!doctype html>
<html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Tarn · сервер</title>
<style>
:root{--bg:#1a1918;--panel:#201f1d;--raised:#2a2826;--line:#383532;--fg:#ece8e2;--dim:#aaa49c;--faint:#7d7871;--accent:#d97757;--ok:#86b98c;--danger:#e58a82}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.5 Roboto,"Segoe UI",system-ui,sans-serif;padding:20px max(16px,env(safe-area-inset-left))}
h1{font-size:22px;margin:0 0 4px}h2{font-size:14px;color:var(--faint);font-weight:500;margin:26px 0 8px}
.sub{color:var(--faint);font-size:13px}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px;margin-top:16px}
.tile{background:var(--panel);border-radius:16px;padding:14px 16px}.tile b{display:block;font-size:26px;font-variant-numeric:tabular-nums}.tile span{color:var(--faint);font-size:13px}
.wrap{overflow-x:auto;background:var(--panel);border-radius:16px}table{border-collapse:collapse;width:100%;font-size:13.5px;font-variant-numeric:tabular-nums}
td,th{padding:9px 12px;text-align:left;border-top:1px solid var(--line);white-space:nowrap}th{color:var(--faint);font-weight:500;border-top:0}
.err{color:var(--danger)}.ok{color:var(--ok)}button{font:inherit;background:var(--raised);color:var(--fg);border:1px solid var(--line);border-radius:10px;padding:4px 10px;cursor:pointer}
button.danger{color:var(--danger)}.bars{display:flex;align-items:flex-end;gap:3px;height:90px;background:var(--panel);border-radius:16px;padding:12px}
.bars i{flex:1;background:var(--accent);border-radius:3px 3px 0 0;min-height:2px}
</style></head><body>
<h1>Tarn · сервер</h1><div class="sub" id="ver"></div>
<div class="grid" id="tiles"></div>
<h2>Запросы за 30 дней</h2><div class="bars" id="bars"></div>
<h2>Модели за неделю</h2><div class="wrap"><table id="models"></table></div>
<h2>Устройства</h2><div class="wrap"><table id="devices"></table></div>
<h2>Последние запросы</h2><div class="wrap"><table id="recent"></table></div>
<script>
const fmt=n=>new Intl.NumberFormat('ru-RU').format(n);
const tok=n=>n>=1e6?(n/1e6).toFixed(1).replace('.',',')+'M':n>=1e3?Math.round(n/1e3)+'k':String(n);
const when=s=>new Date(s).toLocaleString('ru-RU',{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'});
const esc=s=>String(s??'').replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
async function load(){
const r=await fetch('/admin/api');if(!r.ok){document.body.textContent='Нужен ключ';return}
const d=await r.json();
document.getElementById('ver').textContent='Версия '+d.version+' · сейчас идёт '+d.streams+' · заблокировано IP '+d.bans;
const t=[['Запросов сегодня',fmt(d.today.requests)],['Устройств сегодня',fmt(d.todayDevices)],['Ошибок сегодня',fmt(d.today.errors)],['Токенов сегодня',tok(d.today.in+d.today.out)],['Запросов за неделю',fmt(d.week.requests)],['Устройств за неделю',fmt(d.weekDevices)]];
document.getElementById('tiles').innerHTML=t.map(x=>'<div class="tile"><b>'+x[1]+'</b><span>'+x[0]+'</span></div>').join('');
const days=[...d.days].reverse();const max=Math.max(1,...days.map(x=>x.requests));
document.getElementById('bars').innerHTML=days.map(x=>'<i title="'+x.date+': '+x.requests+'" style="height:'+(x.requests/max*100)+'%"></i>').join('');
const models=Object.entries(d.models).sort((a,b)=>b[1].requests-a[1].requests);
document.getElementById('models').innerHTML='<tr><th>Модель</th><th>Запросы</th><th>Ошибки</th><th>Вход</th><th>Выход</th></tr>'+models.map(([n,c])=>'<tr><td>'+esc(n)+'</td><td>'+fmt(c.requests)+'</td><td class="'+(c.errors?'err':'')+'">'+fmt(c.errors)+'</td><td>'+tok(c.in)+'</td><td>'+tok(c.out)+'</td></tr>').join('');
document.getElementById('devices').innerHTML='<tr><th>Устройство</th><th>Последний</th><th>Запросы</th><th>Токены</th><th>Сеть</th><th>Версия</th><th></th></tr>'+d.devices.map(x=>'<tr><td>'+esc(x.id.slice(0,8))+'</td><td>'+when(x.last)+'</td><td>'+fmt(x.requests)+'</td><td>'+tok(x.in+x.out)+'</td><td>'+esc(x.ip)+'</td><td>'+esc(x.app)+'</td><td><button class="'+(x.blocked?'':'danger')+'" data-id="'+esc(x.id)+'" data-b="'+(x.blocked?0:1)+'">'+(x.blocked?'Разблокировать':'Заблокировать')+'</button></td></tr>').join('');
document.getElementById('recent').innerHTML='<tr><th>Время</th><th>Устройство</th><th>Модель</th><th>Код</th><th>Мс</th><th>Вход</th><th>Выход</th></tr>'+d.recent.map(x=>'<tr><td>'+when(x.at)+'</td><td>'+esc(x.device.slice(0,8))+'</td><td>'+esc(x.provider+'/'+x.model)+'</td><td class="'+(x.status>=400||x.err?'err':'ok')+'">'+x.status+(x.err?' '+esc(x.err):'')+'</td><td>'+fmt(x.ms)+'</td><td>'+tok(x.in)+'</td><td>'+tok(x.out)+'</td></tr>').join('');
}
document.addEventListener('click',async e=>{const b=e.target.closest('button[data-id]');if(!b)return;await fetch('/admin/block',{method:'POST',headers:{'Content-Type':'application/json','X-Tarn-Admin':'1'},body:JSON.stringify({device:b.dataset.id,blocked:b.dataset.b==='1'})});load()});
load();setInterval(load,15000);
</script></body></html>`
