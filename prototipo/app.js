"use strict";
/* CRM Clínicas: interface (sem frameworks). Rotas por hash: #painel, #funil, #paciente-12, ... */

const S = { me: null, page: null };
const $ = (sel, el = document) => el.querySelector(sel);
const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];

// ------------------------------------------------------------------ utilidades
function esc(v) {
  return String(v ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
const money = v => (Number(v) || 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const pad = n => String(n).padStart(2, "0");
const isoDate = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const fmtDate = s => s ? `${s.slice(8, 10)}/${s.slice(5, 7)}/${s.slice(0, 4)}` : "";
const fmtDT = s => s ? `${fmtDate(s)} ${s.slice(11, 16)}` : "";
const WEEK = ["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb"];
const daysAgo = iso => Math.floor((Date.now() - new Date(iso + (iso.length <= 19 ? "Z" : "")).getTime()) / 86400000);
const initials = n => (n || "?").split(/\s+/).filter(Boolean).slice(0, 2).map(p => p[0].toUpperCase()).join("");
function ageOf(bd) {
  if (!bd) return null;
  const t = new Date(S.me.today), b = new Date(bd);
  let a = t.getFullYear() - b.getFullYear();
  if (t.getMonth() < b.getMonth() || (t.getMonth() === b.getMonth() && t.getDate() < b.getDate())) a--;
  return a;
}
function addDays(iso, n) { const d = new Date(iso + "T12:00"); d.setDate(d.getDate() + n); return isoDate(d); }

function toast(msg, err = false) {
  const t = document.createElement("div");
  t.className = "toast" + (err ? " err" : "");
  t.textContent = msg;
  document.body.appendChild(t);
  setTimeout(() => t.remove(), err ? 5000 : 2500);
}

// Protótipo: as chamadas vão para a API simulada no navegador (mock.js), com as mesmas regras do servidor.
async function api(method, url, body) {
  if (body && !(body instanceof FormData)) body = JSON.parse(JSON.stringify(body));
  try {
    const data = await MOCK.handle(method, url, body);
    return data === undefined ? null : JSON.parse(JSON.stringify(data));
  } catch (e) {
    if (e?.status === 401) { S.me = null; renderLogin(); throw new Error("401"); }
    const msg = e?.detail || "Erro inesperado";
    toast(msg, true);
    if (!e?.status) console.error(e);
    throw new Error(msg);
  }
}

function confirmBox(text, okLabel = "Confirmar") {
  return new Promise(resolve => {
    const m = modal("Confirmar", `<p>${esc(text)}</p><div class="actions"><button class="primary" id="cOk">${esc(okLabel)}</button><button id="cNo">Voltar</button></div>`);
    const done = v => { m.close(); resolve(v); };
    $("#cOk", m.el).onclick = () => done(true);
    $("#cNo", m.el).onclick = () => done(false);
    $("[data-close]", m.el).onclick = () => done(false);
  });
}

function phoneWa(phone) {
  let d = String(phone || "").replace(/\D/g, "");
  if (!d) return "";
  if (d.length <= 11) d = "55" + d;
  return d;
}
function waLink(phone, text) {
  const p = phoneWa(phone);
  return p ? `https://wa.me/${p}?text=${encodeURIComponent(text || "")}` : "";
}
function fillTemplate(key, vars) {
  const t = S.me.settings.templates[key] || "";
  const all = { clinica: S.me.settings.clinic_name, ...vars };
  all.nome = (all.nome || "").split(" ")[0];
  return t.replace(/\{(\w+)\}/g, (m, k) => all[k] ?? "");
}
// Os botões de WhatsApp sempre abrem a conversa dentro do CRM; sem conexão, levam à tela de conectar e abrem a conversa em seguida.
function waAttrs(phone, text, name) {
  return `data-chat-phone="${esc(phone)}" data-chat-text="${esc(text || "")}" data-chat-name="${esc(name || "")}"`;
}
function waBtn(phone, key, vars, label = "WhatsApp") {
  const text = fillTemplate(key, vars);
  const href = waLink(phone, text);
  return href ? `<a class="btn sm wa" target="_blank" rel="noopener" href="${esc(href)}" ${waAttrs(phone, text, vars?.nome)}>${esc(label)}</a>` : `<span class="muted small">sem telefone</span>`;
}
async function openChat(phone, text, name) {
  const r = await api("POST", "/api/whatsapp/open", { phone, name });
  S.waDraft = { id: r.id, text: text || "" };
  location.hash = `#whatsapp-${r.id}`;
}
document.addEventListener("click", e => {
  const a = e.target.closest("a[data-chat-phone]");
  if (!a) return;
  e.preventDefault(); e.stopPropagation();
  $$(".overlay").forEach(o => o.remove());
  const p = { phone: a.dataset.chatPhone, text: a.dataset.chatText, name: a.dataset.chatName };
  if (S.me?.whatsapp?.connected) return openChat(p.phone, p.text, p.name);
  S.waPending = p;
  toast("Conecte o WhatsApp para conversar por aqui");
  location.hash = "#whatsapp";
}, true);

const stageLabel = k => S.me.stages.find(s => s.key === k)?.label || k;
function stageChip(k) {
  const cls = { fechado: "ok", perdido: "gray", agendado: "warn", avaliado: "warn" }[k] || "";
  return `<span class="chip ${cls}">${esc(stageLabel(k))}</span>`;
}
const STATUS = {
  agendado: ["Agendado", ""], confirmado: ["Confirmado", "ok"], compareceu: ["Compareceu", "ok"],
  faltou: ["Faltou", "bad"], cancelado: ["Cancelado", "gray"],
};
const statusChip = s => `<span class="chip ${STATUS[s]?.[1] || ""}">${STATUS[s]?.[0] || esc(s)}</span>`;
const KIND = { avaliacao: "Avaliação", procedimento: "Procedimento", retorno: "Retorno" };
const FU_KIND = { retorno: "Retorno", pos_procedimento: "Pós-procedimento", reativacao: "Reativação", personalizado: "Lembrete" };
const isAdmin = () => S.me.user.role === "admin";
const activePros = () => S.me.professionals.filter(p => p.active);
const activeProcs = () => S.me.procedures.filter(p => p.active);
const options = (list, sel, empty) =>
  (empty !== undefined ? `<option value="">${esc(empty)}</option>` : "") +
  list.map(o => `<option value="${esc(o.id ?? o)}" ${String(o.id ?? o) === String(sel ?? "") ? "selected" : ""}>${esc(o.name ?? o)}</option>`).join("");

// ------------------------------------------------------------------ modal
function modal(title, html, { wide = false } = {}) {
  const ov = document.createElement("div");
  ov.className = "overlay";
  ov.innerHTML = `<div class="modal ${wide ? "wide" : ""}"><div class="modal-head"><h2>${esc(title)}</h2>
    <button class="ghost" data-close>✕</button></div><div class="modal-body">${html}</div></div>`;
  document.body.appendChild(ov);
  const close = () => ov.remove();
  ov.addEventListener("mousedown", e => { if (e.target === ov) close(); });
  $("[data-close]", ov).onclick = close;
  const first = $("input,select,textarea", ov);
  if (first) setTimeout(() => first.focus(), 30);
  return { el: ov, close };
}
function formData(el) {
  const o = {};
  $$("[name]", el).forEach(i => {
    if (i.type === "checkbox") o[i.name] = i.checked;
    else if (i.type === "file") return;
    else o[i.name] = i.value.trim() === "" ? null : i.value.trim();
  });
  return o;
}

// ------------------------------------------------------------------ ícones
const ICON = {
  painel: '<path d="M3 13h8V3H3v10zm0 8h8v-6H3v6zm10 0h8V11h-8v10zm0-18v6h8V3h-8z"/>',
  funil: '<path d="M3 4h18l-7 8v6l-4 2v-8L3 4z"/>',
  agenda: '<path d="M7 2v2H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2h-2V2h-2v2H9V2H7zm-2 8h14v10H5V10z"/>',
  pacientes: '<path d="M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zm0 2c-4 0-8 2-8 5v1h16v-1c0-3-4-5-8-5z"/>',
  retornos: '<path d="M12 4V1L8 5l4 4V6a6 6 0 1 1-6 6H4a8 8 0 1 0 8-8z"/>',
  whatsapp: '<path d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2zm0 2a8 8 0 1 1-4.1 14.9l-.3-.2-3 .8.8-2.9-.2-.3A8 8 0 0 1 12 4zm-3.2 4c-.2 0-.5 0-.7.3-.3.3-1 1-1 2.4s1 2.8 1.2 3c.1.2 2 3.1 4.9 4.3 2.4 1 2.9.8 3.4.7.5 0 1.7-.7 1.9-1.4.2-.7.2-1.2.2-1.4l-.5-.3-1.8-.9c-.3-.1-.4-.1-.6.1l-.8 1c-.2.2-.3.2-.6.1-.3-.2-1.1-.4-2.1-1.3-.8-.7-1.3-1.5-1.5-1.8-.1-.3 0-.4.1-.5l.4-.5.3-.5v-.5l-.8-2c-.2-.5-.4-.5-.6-.5h-.4z"/>',
  medicos: '<path d="M8 2v6a4 4 0 0 0 8 0V2h-2v6a2 2 0 0 1-4 0V2H8zm4 10a1 1 0 0 0-1 1v2a5 5 0 0 0 10 0v-1.2a2.5 2.5 0 1 0-2 0V15a3 3 0 0 1-6 0v-2a1 1 0 0 0-1-1zm7-1.5a.8.8 0 1 1 0 1.6.8.8 0 0 1 0-1.6z"/>',
  config: '<path d="M19.4 13a7.5 7.5 0 0 0 0-2l2-1.6-2-3.4-2.4 1a7 7 0 0 0-1.7-1L15 3h-4l-.3 3a7 7 0 0 0-1.7 1l-2.4-1-2 3.4 2 1.6a7.5 7.5 0 0 0 0 2l-2 1.6 2 3.4 2.4-1a7 7 0 0 0 1.7 1L11 21h4l.3-3a7 7 0 0 0 1.7-1l2.4 1 2-3.4-2-1.6zM13 15a3 3 0 1 1 0-6 3 3 0 0 1 0 6z"/>',
};
const icon = k => `<svg viewBox="0 0 24 24" fill="currentColor">${ICON[k]}</svg>`;

// ------------------------------------------------------------------ login
async function renderLogin() {
  const cfg = { allow_signup: true };
  $("#root").innerHTML = `<div class="login"><div class="login-pitch">
      <div class="logo">CRM Clínicas</div>
      <h1>Do primeiro contato ao retorno do paciente.</h1>
      <ul><li>Funil de leads com origem de cada campanha</li><li>Agenda por profissional, com confirmação pelo WhatsApp</li>
      <li>Ficha com anamnese, procedimentos e fotos de antes e depois</li><li>Retornos, aniversários e pacientes sumidos no dia certo</li></ul>
    </div><div class="card">
    <h2>Entrar</h2>
    <form id="fLogin">
      <div class="field"><label>E-mail</label><input name="email" type="email" required autocomplete="username" value="camila@bellapele.com.br"></div>
      <div class="field"><label>Senha</label><input name="password" type="password" autocomplete="off" value="demonstracao"></div>
      <button class="primary" style="width:100%;justify-content:center">Entrar na demonstração</button>
      <p class="small muted" style="text-align:center;margin:12px 0 0">Protótipo com dados fictícios, salvos só neste navegador.</p>
    </form>
    ${cfg.allow_signup ? `<p class="small muted" style="text-align:center;margin-top:16px">Nova clínica? <a href="#" id="toSignup">Criar conta</a></p>` : ""}
    <form id="fSignup" class="hidden">
      <div class="field"><label>Nome da clínica</label><input name="clinic_name" required></div>
      <div class="field"><label>Seu nome</label><input name="name" required></div>
      <div class="field"><label>E-mail</label><input name="email" type="email" required autocomplete="username"></div>
      <p class="small muted">Começa uma clínica em branco, para mostrar a configuração inicial. Os dados de demonstração voltam em "Restaurar demonstração".</p>
      <button class="primary" style="width:100%;justify-content:center">Criar conta da clínica</button>
      <p class="small muted" style="text-align:center"><a href="#" id="toLogin">Já tenho conta</a></p>
    </form></div></div>`;
  const swap = e => { e.preventDefault(); $("#fLogin").classList.toggle("hidden"); $("#fSignup").classList.toggle("hidden"); $("#toSignup")?.parentElement.classList.toggle("hidden"); };
  $("#toSignup")?.addEventListener("click", swap);
  $("#toLogin").addEventListener("click", swap);
  $("#fLogin").onsubmit = async e => { e.preventDefault(); await api("POST", "/api/auth/login", formData(e.target)); boot(); };
  $("#fSignup").onsubmit = async e => { e.preventDefault(); await api("POST", "/api/auth/signup", formData(e.target)); location.hash = "#config"; boot(); };
}

// ------------------------------------------------------------------ casca
async function loadMe() { S.me = await api("GET", "/api/me"); }

async function boot() {
  try { await loadMe(); } catch { return; }
  shell();
  route();
}

function shell() {
  const pages = [["painel", "Painel"], ["funil", "Funil"], ["agenda", "Agenda"], ["pacientes", "Pacientes"], ["whatsapp", "WhatsApp"],
    ["medicos", "Médicos"], ["retornos", "Retornos"]];
  if (isAdmin()) pages.push(["config", "Ajustes"]);
  const badges = { retornos: "fuBadge", whatsapp: "waBadge" };
  $("#root").innerHTML = `<div class="app"><aside class="side">
      <div class="brand">CRM Clínicas<small>${esc(S.me.settings.clinic_name)}</small></div>
      <nav class="nav">${pages.map(([k, l]) => `<a href="#${k}" data-page="${k}">${icon(k)}<span>${l}</span>${badges[k] ? `<span class="badge hidden" id="${badges[k]}"></span>` : ""}</a>`).join("")}</nav>
      <div class="me">${esc(S.me.user.name)}<br>${esc(S.me.user.email)}
        <div class="actions" style="margin-top:8px"><button class="sm" id="logout">Sair</button><button class="sm" id="reset">Restaurar demonstração</button></div>
        <div class="proto">Protótipo · dados fictícios</div></div>
    </aside><main id="main"></main></div>`;
  $("#logout").onclick = async () => { await api("POST", "/api/auth/logout"); S.me = null; renderLogin(); };
  $("#reset").onclick = async () => {
    if (!(await confirmBox("Voltar a clínica de demonstração ao estado inicial? O que foi alterado nesta apresentação será descartado.", "Restaurar"))) return;
    MOCK.reset(); location.hash = "#painel"; boot();
  };
  waBadge();
}
async function waBadge() {
  const w = (await api("GET", "/api/me")).whatsapp;
  S.me.whatsapp = w;
  const b = $("#waBadge");
  if (b) { b.textContent = w.unread; b.classList.toggle("hidden", !(w.connected && w.unread)); }
}

const ROUTES = {};
async function route() {
  if (!S.me) return;
  $$(".overlay").forEach(o => o.remove());
  let [page, arg] = location.hash.slice(1).split("-");
  if (!ROUTES[page]) page = "painel";
  const fn = ROUTES[page] || ROUTES.painel;
  $$(".nav a").forEach(a => a.classList.toggle("active", a.dataset.page === (page === "paciente" ? "pacientes" : page)));
  S.page = page;
  const main = $("#main");
  main.innerHTML = `<p class="muted">Carregando…</p>`;
  try { await fn(main, arg); } catch (e) { if (e.message !== "401") console.error(e); }
  window.scrollTo(0, 0);
}
window.addEventListener("hashchange", route);

// ------------------------------------------------------------------ painel
ROUTES.painel = async (main) => {
  const month = S.dashMonth || S.me.today.slice(0, 7);
  const d = await api("GET", `/api/dashboard?month=${month}`);
  const k = d.kpis;
  const maxF = Math.max(1, ...d.funnel.map(f => f.count));
  const badge = $("#fuBadge");
  if (badge) { badge.textContent = k.pending_followups; badge.classList.toggle("hidden", !k.pending_followups); }
  main.innerHTML = `
    <div class="top"><h1 class="grow">Olá, ${esc(S.me.user.name.replace(/^(dra?\.?|doutora?)\s+/i, "").split(" ")[0])}</h1>
      <input type="month" id="month" value="${d.month}" style="width:auto"></div>
    <div class="kpis">
      <div class="kpi"><div class="l">Novos leads</div><div class="v">${k.new_leads}</div><div class="s">${k.closed_from_leads} fecharam (${k.conversion}%)</div></div>
      <div class="kpi"><div class="l">Agendamentos</div><div class="v">${k.appointments}</div><div class="s">${k.evaluations} avaliações</div></div>
      <div class="kpi"><div class="l">Comparecimentos</div><div class="v">${k.attended}</div><div class="s">${k.missed} faltas (${k.no_show_rate}%)</div></div>
      <div class="kpi"><div class="l">Faturamento</div><div class="v">${money(k.revenue)}</div><div class="s">${k.procedures_done} procedimentos</div></div>
      <div class="kpi"><div class="l">Ticket médio</div><div class="v">${money(k.avg_ticket)}</div><div class="s">por paciente atendido</div></div>
      <div class="kpi"><div class="l">Retornos para hoje</div><div class="v">${k.pending_followups}</div><div class="s"><a href="#retornos">ver lista</a></div></div>
    </div>
    <div class="grid g2">
      <div class="card"><h2>Agenda de hoje</h2>${d.today.length ? d.today.map(a => `
        <div class="list-item"><b style="width:46px">${a.starts_at.slice(11, 16)}</b>
          <div class="info"><a href="#paciente-${a.patient_id}"><b>${esc(a.patient_name)}</b></a>
          <span class="muted small">${esc(a.procedure_name || KIND[a.kind])}${a.professional_name ? " · " + esc(a.professional_name) : ""}</span></div>
          ${statusChip(a.status)}</div>`).join("") : `<div class="empty">Nenhum atendimento hoje.</div>`}</div>
      <div class="card"><h2>Funil (agora)</h2>${d.funnel.map(f => `
        <div class="funnel-row"><span>${esc(f.label)}</span><div class="bar"><div style="width:${f.count / maxF * 100}%"></div></div><b class="num">${f.count}</b></div>`).join("")}
        <p class="small muted" style="margin-bottom:0"><a href="#funil">Abrir funil →</a></p></div>
      <div class="card"><h2>Origem dos leads no mês</h2>${d.by_source.length ? `<table><tr><th>Origem</th><th class="num">Leads</th><th class="num">Fecharam</th><th class="num">Faturamento</th></tr>
        ${d.by_source.map(r => `<tr><td>${esc(r.source)}</td><td class="num">${r.leads}</td><td class="num">${r.closed}</td><td class="num">${money(r.revenue)}</td></tr>`).join("")}</table>` : `<div class="empty">Sem dados no mês.</div>`}</div>
      <div class="card"><h2>Procedimentos no mês</h2>${d.by_procedure.length ? `<table><tr><th>Procedimento</th><th class="num">Qtd.</th><th class="num">Faturamento</th></tr>
        ${d.by_procedure.map(r => `<tr><td>${esc(r.procedure)}</td><td class="num">${r.count}</td><td class="num">${money(r.revenue)}</td></tr>`).join("")}</table>` : `<div class="empty">Sem procedimentos no mês.</div>`}</div>
      <div class="card"><h2>Motivos de perda no mês</h2>${d.lost_reasons.length ? d.lost_reasons.map(r => `
        <div class="list-item"><div class="info">${esc(r.reason)}</div><b>${r.n}</b></div>`).join("") : `<div class="empty">Nenhum lead perdido no mês.</div>`}</div>
    </div>`;
  $("#month").onchange = e => { S.dashMonth = e.target.value; route(); };
};

// ------------------------------------------------------------------ funil
ROUTES.funil = async (main) => {
  const list = await api("GET", "/api/patients?view=funnel");
  main.innerHTML = `<div class="top"><h1 class="grow">Funil de leads</h1>
      <input id="fq" placeholder="Filtrar por nome ou interesse" style="max-width:260px">
      <button class="primary" id="newLead">+ Novo lead</button></div>
    <p class="small muted" style="margin-top:-8px">Arraste os cartões entre as colunas. Ao agendar, comparecer ou registrar um procedimento, o lead avança sozinho. Fechados e perdidos ficam aqui por 30 dias.</p>
    <div class="kanban">${S.me.stages.map(s => `<div class="col" data-stage="${s.key}">
      <div class="col-head">${esc(s.label)} <span data-count></span></div><div data-cards></div></div>`).join("")}</div>`;
  const draw = () => {
    const q = $("#fq").value.toLowerCase();
    S.me.stages.forEach(s => {
      const col = $(`.col[data-stage=${s.key}]`);
      const items = list.filter(p => p.stage === s.key && (!q || (p.name + " " + (p.interest || "")).toLowerCase().includes(q)));
      $("[data-count]", col).textContent = items.length;
      $("[data-cards]", col).innerHTML = items.map(p => {
        const days = daysAgo(p.stage_changed_at);
        const stale = ["novo", "contato"].includes(p.stage) && days >= 2;
        return `<div class="lead" draggable="true" data-id="${p.id}">
          <b>${esc(p.name)}</b>
          <div class="meta">${p.interest ? `<span>${esc(p.interest)}</span>` : ""}${p.source ? `<span class="chip gray">${esc(p.source)}</span>` : ""}</div>
          <div class="meta" style="margin-top:6px">
            <span class="${stale ? "old" : ""}">${days === 0 ? "hoje" : days + "d nesta etapa"}</span>
            ${p.next_appointment ? `<span>· ${fmtDT(p.next_appointment)}</span>` : ""}
            ${p.stage === "perdido" && p.lost_reason ? `<span>· ${esc(p.lost_reason)}</span>` : ""}
            <span style="margin-left:auto">${p.phone ? (() => { const tx = fillTemplate("lead", { nome: p.name, procedimento: p.interest || "nossos tratamentos" }); return `<a class="btn sm wa" target="_blank" rel="noopener" href="${esc(waLink(p.phone, tx))}" ${waAttrs(p.phone, tx, p.name)} data-wa>WA</a>`; })() : ""}</span>
          </div></div>`;
      }).join("");
    });
  };
  draw();
  $("#fq").oninput = draw;
  $("#newLead").onclick = () => patientForm({ stage: "novo" }, () => route());
  const kb = $(".kanban");
  kb.addEventListener("click", e => {
    if (e.target.closest("[data-wa]")) {
      const id = e.target.closest(".lead").dataset.id;
      api("POST", `/api/patients/${id}/notes`, { kind: "whatsapp", text: "Mensagem enviada pelo WhatsApp (funil)" })
        .then(() => { const p = list.find(x => x.id == id); if (p.stage === "novo") { p.stage = "contato"; p.stage_changed_at = new Date().toISOString().slice(0, 19); draw(); } });
      return;
    }
    const card = e.target.closest(".lead");
    if (card) location.hash = `#paciente-${card.dataset.id}`;
  });
  kb.addEventListener("dragstart", e => { const c = e.target.closest(".lead"); if (c) { c.classList.add("dragging"); e.dataTransfer.setData("text/plain", c.dataset.id); } });
  kb.addEventListener("dragend", e => e.target.closest(".lead")?.classList.remove("dragging"));
  $$(".col", kb).forEach(col => {
    col.addEventListener("dragover", e => { e.preventDefault(); col.classList.add("over"); });
    col.addEventListener("dragleave", () => col.classList.remove("over"));
    col.addEventListener("drop", async e => {
      e.preventDefault(); col.classList.remove("over");
      const id = e.dataTransfer.getData("text/plain");
      const p = list.find(x => String(x.id) === id);
      const stage = col.dataset.stage;
      if (!p || p.stage === stage) return;
      const commit = async reason => {
        await api("POST", `/api/patients/${id}/stage`, { stage, lost_reason: reason });
        p.stage = stage; p.lost_reason = reason; p.stage_changed_at = new Date().toISOString().slice(0, 19);
        draw();
      };
      if (stage === "perdido") lostReason(commit); else commit(null);
    });
  });
};

function lostReason(done) {
  const m = modal("Por que o lead foi perdido?", `
    <div class="field"><select id="lr">${options(S.me.settings.lost_reasons)}</select></div>
    <div class="field"><input id="lrOther" placeholder="Detalhe (opcional)"></div>
    <div class="actions"><button class="primary" id="ok">Marcar como perdido</button></div>`);
  $("#ok", m.el).onclick = () => {
    const extra = $("#lrOther", m.el).value.trim();
    m.close();
    done($("#lr", m.el).value + (extra ? ` – ${extra}` : ""));
  };
}

// ------------------------------------------------------------------ cadastro de paciente
function patientForm(p = {}, onSaved) {
  const editing = !!p.id;
  const m = modal(editing ? "Editar dados" : (p.stage === "novo" ? "Novo lead" : "Novo paciente"), `
    <form>
      <div class="row"><div class="field"><label>Nome *</label><input name="name" required value="${esc(p.name)}"></div>
        <div class="field"><label>Telefone / WhatsApp</label><input name="phone" value="${esc(p.phone)}" placeholder="(11) 99999-9999"></div></div>
      <div class="row"><div class="field"><label>Origem</label><select name="source">${options(S.me.settings.sources, p.source, "—")}</select></div>
        <div class="field"><label>Campanha</label><input name="campaign" value="${esc(p.campaign)}"></div></div>
      <div class="field"><label>Interesse</label><input name="interest" list="procList" value="${esc(p.interest)}" placeholder="Ex.: toxina botulínica">
        <datalist id="procList">${activeProcs().map(x => `<option value="${esc(x.name)}">`).join("")}</datalist></div>
      ${editing || p.stage !== "novo" ? `<div class="row">
        <div class="field"><label>E-mail</label><input name="email" type="email" value="${esc(p.email)}"></div>
        <div class="field"><label>Nascimento</label><input name="birth_date" type="date" value="${esc(p.birth_date)}"></div>
        <div class="field"><label>CPF</label><input name="cpf" value="${esc(p.cpf)}"></div></div>
      <div class="row"><div class="field"><label>Gênero</label><select name="gender">${options(["Feminino", "Masculino", "Outro"], p.gender, "—")}</select></div>
        <div class="field"><label>Endereço</label><input name="address" value="${esc(p.address)}"></div></div>` : ""}
      <div class="field"><label>Observações</label><textarea name="notes">${esc(p.notes)}</textarea></div>
      ${!editing ? `<div class="field"><label>Etapa</label><select name="stage">${S.me.stages.map(s => `<option value="${s.key}" ${s.key === (p.stage || "novo") ? "selected" : ""}>${esc(s.label)}</option>`).join("")}</select></div>` : ""}
      <div class="field"><label class="check"><input type="checkbox" name="consent_lgpd" ${p.consent_lgpd ? "checked" : ""}> Paciente autorizou o uso dos dados (LGPD)</label></div>
      <div class="actions"><button class="primary">${editing ? "Salvar" : "Cadastrar"}</button></div>
    </form>`);
  $("form", m.el).onsubmit = async e => {
    e.preventDefault();
    const data = formData(e.target);
    if (editing) data.anamnese = p.anamnese;
    const r = editing ? await api("PUT", `/api/patients/${p.id}`, data) : await api("POST", "/api/patients", data);
    m.close();
    toast(editing ? "Dados salvos" : "Cadastrado");
    onSaved?.(r?.id || p.id);
  };
}

// ------------------------------------------------------------------ agenda
ROUTES.agenda = async (main) => {
  S.cal = S.cal || { view: innerWidth < 860 ? "dia" : "semana", date: S.me.today, pro: "" };
  const c = S.cal;
  const base = new Date(c.date + "T12:00");
  let days;
  if (c.view === "semana") {
    const monday = new Date(base); monday.setDate(base.getDate() - ((base.getDay() + 6) % 7));
    days = [...Array(7)].map((_, i) => { const d = new Date(monday); d.setDate(monday.getDate() + i); return isoDate(d); });
  } else days = [c.date];
  const start = days[0], end = addDays(days[days.length - 1], 1);
  const appts = await api("GET", `/api/appointments?start=${start}&end=${end}${c.pro ? "&professional_id=" + c.pro : ""}`);

  // colunas: dias (semana) ou profissionais (dia)
  let cols;
  if (c.view === "semana") cols = days.map(d => ({ key: d, date: d, label: `${WEEK[new Date(d + "T12:00").getDay()]} ${d.slice(8, 10)}/${d.slice(5, 7)}`, items: appts.filter(a => a.starts_at.startsWith(d)) }));
  else {
    const pros = c.pro ? S.me.professionals.filter(p => String(p.id) === c.pro) : activePros();
    cols = pros.map(p => ({ key: p.id, date: c.date, pro: p.id, label: p.name, items: appts.filter(a => a.professional_id === p.id) }));
    const orphan = appts.filter(a => !a.professional_id || !pros.some(p => p.id === a.professional_id));
    if (orphan.length || !cols.length) cols.push({ key: "x", date: c.date, label: "Sem profissional", items: orphan });
  }
  const H0 = 7, H1 = 21, PX = 60;
  const hours = [...Array(H1 - H0)].map((_, i) => H0 + i);
  const title = c.view === "semana" ? `${fmtDate(start).slice(0, 5)} a ${fmtDate(days[6]).slice(0, 5)}` :
    `${WEEK[base.getDay()]}, ${fmtDate(c.date)}`;

  main.innerHTML = `<div class="top">
      <h1>Agenda</h1><div class="actions grow">
      <button id="prev">‹</button><button id="today">Hoje</button><button id="next">›</button>
      <b style="margin-left:6px">${title}</b></div>
      <select id="view" style="width:auto"><option value="semana" ${c.view === "semana" ? "selected" : ""}>Semana</option><option value="dia" ${c.view === "dia" ? "selected" : ""}>Dia (por profissional)</option></select>
      <select id="pro" style="width:auto">${options(activePros(), c.pro, "Todos os profissionais")}</select>
      <button class="primary" id="newAppt">+ Agendar</button></div>
    <div class="cal" style="grid-template-columns:52px repeat(${cols.length}, minmax(${c.view === "semana" ? 110 : 160}px,1fr))">
      <div class="cal-head" style="left:0;z-index:4"></div>
      ${cols.map(col => `<div class="cal-head ${col.date === S.me.today && c.view === "semana" ? "today" : ""}">${esc(col.label)}</div>`).join("")}
      <div class="cal-times">${hours.map(h => `<div class="cal-time">${pad(h)}:00</div>`).join("")}</div>
      ${cols.map((col, i) => `<div class="cal-col ${col.date === S.me.today ? "today" : ""}" data-i="${i}" style="height:${hours.length * PX}px"></div>`).join("")}
    </div>`;

  $$(".cal-col", main).forEach(el => {
    const col = cols[el.dataset.i];
    const items = col.items.map(a => ({ a, s: toMin(a.starts_at), e: Math.max(toMin(a.ends_at), toMin(a.starts_at) + 20) })).sort((x, y) => x.s - y.s);
    // distribui em faixas lado a lado quando há sobreposição
    const lanes = [];
    items.forEach(it => { let l = lanes.findIndex(end => end <= it.s); if (l < 0) { l = lanes.length; lanes.push(0); } lanes[l] = it.e; it.lane = l; });
    const n = Math.max(1, lanes.length);
    // horário em que o profissional não atende (cadastro em Médicos) fica em cinza
    const pf = S.me.professionals.find(p => p.id === (col.pro || +c.pro));
    let off = "";
    if (pf && pf.days) {
      const y = m => (m - H0 * 60) * PX / 60;
      if (!pf.days.includes(new Date(col.date + "T12:00").getDay())) off = `<div class="off" style="top:0;height:100%"><span>Não atende neste dia</span></div>`;
      else {
        const sMin = toMin("0000-00-00T" + pf.start), eMin = toMin("0000-00-00T" + pf.end);
        if (sMin > H0 * 60) off += `<div class="off" style="top:0;height:${y(sMin)}px"></div>`;
        if (eMin < H1 * 60) off += `<div class="off" style="top:${y(eMin)}px;bottom:0"></div>`;
      }
    }
    el.innerHTML = off + items.map(({ a, s, e, lane }) => {
      const color = a.professional_color || "#0b7a5c";
      return `<div class="appt s-${a.status}" data-id="${a.id}" style="top:${(s - H0 * 60) * PX / 60}px;height:${(e - s) * PX / 60 - 2}px;left:calc(${lane / n * 100}% + 2px);width:calc(${100 / n}% - 4px);background:${color}1f;border-left-color:${color}">
        <span class="st">${{ confirmado: "✓", compareceu: "✓✓", faltou: "✗" }[a.status] || ""}</span>
        <b>${a.starts_at.slice(11, 16)} ${esc(a.patient_name)}</b><br>${esc(a.procedure_name || KIND[a.kind])}${c.view === "semana" && a.professional_name ? `<br><span class="muted">${esc(a.professional_name)}</span>` : ""}</div>`;
    }).join("");
    if (col.date === S.me.today) {
      const now = new Date(); const m = now.getHours() * 60 + now.getMinutes();
      if (m >= H0 * 60 && m <= H1 * 60) el.insertAdjacentHTML("beforeend", `<div class="now-line" style="top:${(m - H0 * 60) * PX / 60}px"></div>`);
    }
    el.addEventListener("click", e => {
      const ap = e.target.closest(".appt");
      if (ap) return apptModal(appts.find(a => a.id == ap.dataset.id));
      const y = e.clientY - el.getBoundingClientRect().top;
      const min = H0 * 60 + Math.floor(y / PX * 60 / 15) * 15;
      apptModal({ starts_at: `${col.date}T${pad(Math.floor(min / 60))}:${pad(min % 60)}`, professional_id: col.pro || (c.pro ? +c.pro : null) });
    });
  });
  const shift = n => { c.date = addDays(c.date, c.view === "semana" ? 7 * n : n); route(); };
  $("#prev").onclick = () => shift(-1);
  $("#next").onclick = () => shift(1);
  $("#today").onclick = () => { c.date = S.me.today; route(); };
  $("#view").onchange = e => { c.view = e.target.value; route(); };
  $("#pro").onchange = e => { c.pro = e.target.value; route(); };
  $("#newAppt").onclick = () => apptModal({ starts_at: `${c.date}T09:00`, professional_id: c.pro ? +c.pro : null });
};
const toMin = s => +s.slice(11, 13) * 60 + +s.slice(14, 16);

function patientPicker(el, onPick) {
  el.innerHTML = `<div class="picker"><input placeholder="Buscar paciente por nome ou telefone" autocomplete="off"><div class="picker-results hidden"></div></div>
    <div class="small" style="margin-top:4px"><a href="#" data-new>+ Cadastrar paciente novo</a></div>
    <div class="row hidden" data-quick style="margin-top:8px"><input placeholder="Nome" data-qn><input placeholder="Telefone" data-qp></div>`;
  const input = $("input", el), res = $(".picker-results", el);
  let timer;
  input.oninput = () => {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      const q = input.value.trim();
      if (q.length < 2) { res.classList.add("hidden"); return; }
      const list = await api("GET", `/api/patients?q=${encodeURIComponent(q)}`);
      res.innerHTML = list.slice(0, 12).map(p => `<div data-id="${p.id}"><b>${esc(p.name)}</b> <span class="muted small">${esc(p.phone || "")}</span></div>`).join("") || `<div class="muted">Ninguém encontrado</div>`;
      res.classList.remove("hidden");
      $$("[data-id]", res).forEach(d => d.onclick = () => {
        const p = list.find(x => x.id == d.dataset.id);
        input.value = p.name; res.classList.add("hidden"); onPick(p);
      });
    }, 200);
  };
  $("[data-new]", el).onclick = e => { e.preventDefault(); $("[data-quick]", el).classList.toggle("hidden"); onPick(null); };
  return { quick: () => $("[data-quick]", el).classList.contains("hidden") ? null : { name: $("[data-qn]", el).value.trim(), phone: $("[data-qp]", el).value.trim() } };
}

function apptModal(a, onDone) {
  const editing = !!a.id;
  const done = onDone || (() => route());
  let patient = a.patient_id ? { id: a.patient_id, name: a.patient_name, phone: a.patient_phone } : null;
  const proc = S.me.procedures.find(p => p.id === a.procedure_id);
  const dur = editing ? toMin(a.ends_at) - toMin(a.starts_at) : (proc?.duration_min || 60);
  const m = modal(editing ? "Agendamento" : "Novo agendamento", `
    ${editing ? `<div class="actions" style="margin-bottom:14px">${statusChip(a.status)}
        <a href="#paciente-${a.patient_id}" data-close-link><b>${esc(a.patient_name)}</b></a>
        <span class="grow"></span>
        ${waBtn(a.patient_phone, "confirmacao", { nome: a.patient_name, data: fmtDate(a.starts_at), hora: a.starts_at.slice(11, 16), procedimento: a.procedure_name || KIND[a.kind], profissional: a.professional_name || "nossa equipe" }, "Pedir confirmação")}</div>
      <div class="actions" style="margin-bottom:16px">
        ${["confirmado", "compareceu", "faltou", "cancelado", "agendado"].filter(s => s !== a.status).map(s => `<button class="sm" data-status="${s}">${{ agendado: "Voltar p/ agendado", confirmado: "Confirmou", compareceu: "Compareceu", faltou: "Faltou", cancelado: "Cancelar" }[s]}</button>`).join("")}
      </div>` : `<div class="field"><label>Paciente *</label><div id="pick"></div></div>`}
    <form>
      <div class="row"><div class="field"><label>Tipo</label><select name="kind">${Object.entries(KIND).map(([k, v]) => `<option value="${k}" ${k === (a.kind || "avaliacao") ? "selected" : ""}>${v}</option>`).join("")}</select></div>
        <div class="field"><label>Procedimento</label><select name="procedure_id">${options(activeProcs().concat(proc && !proc.active ? [proc] : []), a.procedure_id, "—")}</select></div></div>
      <div class="field"><label>Profissional</label><select name="professional_id">${options(activePros(), a.professional_id, "—")}</select></div>
      <div class="row"><div class="field"><label>Data</label><input type="date" name="date" value="${a.starts_at.slice(0, 10)}" required></div>
        <div class="field"><label>Hora</label><input type="time" name="time" value="${a.starts_at.slice(11, 16)}" step="300" required></div>
        <div class="field"><label>Duração (min)</label><input type="number" name="duration_min" value="${dur}" min="5" step="5"></div>
        <div class="field"><label>Valor (R$)</label><input type="number" name="price" value="${a.price ?? ""}" min="0" step="0.01" placeholder="do procedimento"></div></div>
      <div class="field"><label>Observações</label><textarea name="notes">${esc(a.notes)}</textarea></div>
      <div class="actions"><button class="primary">${editing ? "Salvar alterações" : "Agendar"}</button></div>
    </form>`);
  let picker;
  if (!editing) {
    if (a.patient_id) $("#pick", m.el).innerHTML = `<b>${esc(a.patient_name)}</b>`;
    else picker = patientPicker($("#pick", m.el), p => { patient = p; });
  }
  const f = $("form", m.el);
  f.procedure_id.onchange = () => {
    const p = S.me.procedures.find(x => x.id == f.procedure_id.value);
    if (p) { f.duration_min.value = p.duration_min; if (f.kind.value !== "avaliacao") f.price.value = p.price; }
  };
  f.kind.onchange = () => { if (f.kind.value === "avaliacao") f.price.value = 0; };
  $("[data-close-link]", m.el)?.addEventListener("click", m.close);
  $$("[data-status]", m.el).forEach(b => b.onclick = async () => {
    await api("POST", `/api/appointments/${a.id}/status`, { status: b.dataset.status });
    toast(b.dataset.status === "compareceu" && a.kind !== "avaliacao" && a.procedure_id ? "Presença registrada: procedimento e retornos lançados" : "Status atualizado");
    m.close(); done();
  });
  f.onsubmit = async e => {
    e.preventDefault();
    const d = formData(f);
    if (!editing && !patient) {
      const q = picker?.quick();
      if (!q || !q.name) return toast("Escolha ou cadastre o paciente", true);
      const r = await api("POST", "/api/patients", { name: q.name, phone: q.phone || null, stage: "contato" });
      patient = { id: r.id };
    }
    const body = {
      patient_id: patient?.id || a.patient_id, kind: d.kind, procedure_id: d.procedure_id ? +d.procedure_id : null,
      professional_id: d.professional_id ? +d.professional_id : null, starts_at: `${d.date}T${d.time}`,
      duration_min: d.duration_min ? +d.duration_min : null, price: d.price !== null ? +d.price : null, notes: d.notes,
    };
    if (editing) await api("PUT", `/api/appointments/${a.id}`, body); else await api("POST", "/api/appointments", body);
    toast(editing ? "Agendamento atualizado" : "Agendado");
    m.close(); done();
  };
}

// ------------------------------------------------------------------ pacientes
ROUTES.pacientes = async (main) => {
  main.innerHTML = `<div class="top"><h1 class="grow">Pacientes e leads</h1>
      <input id="q" placeholder="Nome, telefone, e-mail ou CPF" style="max-width:280px" value="${esc(S.pq || "")}">
      <select id="st" style="width:auto"><option value="">Todas as etapas</option>${S.me.stages.map(s => `<option value="${s.key}" ${S.pst === s.key ? "selected" : ""}>${esc(s.label)}</option>`).join("")}</select>
      ${isAdmin() ? `<button id="bCsv" title="Copia a lista para colar no Excel ou Google Planilhas">Copiar planilha</button>` : ""}
      <button class="primary" id="newP">+ Novo paciente</button></div>
    <div class="card" style="padding:4px 8px;overflow-x:auto"><table id="tbl"></table></div>`;
  const load = async () => {
    const list = await api("GET", `/api/patients?q=${encodeURIComponent(S.pq || "")}&stage=${S.pst || ""}`);
    $("#tbl").innerHTML = `<tr><th>Nome</th><th>Telefone</th><th>Etapa</th><th>Origem</th><th>Última visita</th><th>Próximo horário</th><th class="num">Total gasto</th></tr>` +
      (list.length ? list.map(p => `<tr class="click" data-id="${p.id}"><td><b>${esc(p.name)}</b>${p.interest ? `<br><span class="small muted">${esc(p.interest)}</span>` : ""}</td>
        <td>${esc(p.phone || "")}</td><td>${stageChip(p.stage)}</td><td>${esc(p.source || "")}</td>
        <td>${fmtDate(p.last_visit)}</td><td>${fmtDT(p.next_appointment)}</td><td class="num">${p.total_spent ? money(p.total_spent) : ""}</td></tr>`).join("")
        : `<tr><td colspan="7" class="empty">Nenhum paciente encontrado.</td></tr>`);
    $$("tr[data-id]").forEach(tr => tr.onclick = () => location.hash = `#paciente-${tr.dataset.id}`);
  };
  let t;
  $("#q").oninput = e => { S.pq = e.target.value; clearTimeout(t); t = setTimeout(load, 250); };
  $("#st").onchange = e => { S.pst = e.target.value; load(); };
  $("#bCsv")?.addEventListener("click", async () => {
    try { await navigator.clipboard.writeText(MOCK.csv().replace(/;/g, "\t")); toast("Lista copiada: cole no Excel ou no Google Planilhas"); }
    catch { toast("Não foi possível copiar neste navegador", true); }
  });
  $("#newP").onclick = () => patientForm({ stage: "contato" }, id => location.hash = `#paciente-${id}`);
  await load();
};

// ------------------------------------------------------------------ ficha do paciente
const ANAMNESE = [
  ["alergias", "Alergias (medicamentos, anestésicos, cosméticos)", "text"],
  ["medicamentos", "Medicamentos em uso", "text"],
  ["gestante", "Gestante ou amamentando", "bool"],
  ["anticoagulante", "Usa anticoagulante / AAS", "bool"],
  ["isotretinoina", "Usou isotretinoína nos últimos 6 meses", "bool"],
  ["diabetes", "Diabetes", "bool"],
  ["hipertensao", "Hipertensão", "bool"],
  ["autoimune", "Doença autoimune", "bool"],
  ["herpes", "Herpes recorrente", "bool"],
  ["queloide", "Tendência a queloide", "bool"],
  ["tabagismo", "Fumante", "bool"],
  ["anteriores", "Procedimentos estéticos anteriores", "text"],
  ["queixa", "Queixa principal / objetivo", "text"],
  ["obs", "Outras observações clínicas", "text"],
];

ROUTES.paciente = async (main, id) => {
  const p = await api("GET", `/api/patients/${id}`);
  const tab = S.ptab || "historico";
  const flags = ANAMNESE.filter(([k, , t]) => t === "bool" && p.anamnese[k]).map(([, l]) => l);
  if (p.anamnese.alergias) flags.unshift("Alergias: " + p.anamnese.alergias);
  const total = p.treatments.reduce((s, t) => s + t.value, 0);
  const age = ageOf(p.birth_date);
  const next = p.appointments.filter(a => a.starts_at >= S.me.today && ["agendado", "confirmado"].includes(a.status)).pop();
  main.innerHTML = `
    <div class="top"><a href="#pacientes" class="muted">← Pacientes</a></div>
    <div class="card"><div class="patient-head">
      <div class="avatar">${esc(initials(p.name))}</div>
      <div style="flex:1;min-width:220px"><h1>${esc(p.name)}</h1>
        <div class="muted" style="margin-top:4px">${[p.phone, p.email, age !== null ? age + " anos" : null, p.source ? "Origem: " + p.source + (p.campaign ? " / " + p.campaign : "") : null].filter(Boolean).map(esc).join(" · ")}</div>
        <div class="actions" style="margin-top:8px">${stageChip(p.stage)} ${p.lost_reason && p.stage === "perdido" ? `<span class="small muted">${esc(p.lost_reason)}</span>` : ""}
          ${p.consent_lgpd ? `<span class="chip ok">LGPD ok</span>` : `<span class="chip warn">Sem consentimento LGPD</span>`}
          <span class="small muted">Total gasto: <b>${money(total)}</b> · ${p.treatments.length} procedimento(s)${next ? ` · Próximo: <b>${fmtDT(next.starts_at)}</b>` : ""}</span></div>
      </div>
      <div class="actions">
        ${p.phone ? `<a class="btn wa" target="_blank" rel="noopener" href="${esc(waLink(p.phone, ""))}" id="waOpen" ${waAttrs(p.phone, "", p.name)}>WhatsApp</a>` : ""}
        <select id="stageSel" style="width:auto">${S.me.stages.map(s => `<option value="${s.key}" ${s.key === p.stage ? "selected" : ""}>${esc(s.label)}</option>`).join("")}</select>
        <button class="primary" id="bAgendar">Agendar</button>
      </div></div>
      ${flags.length ? `<div class="alert"><b>Atenção:</b> ${flags.map(esc).join(" · ")}</div>` : ""}
    </div>
    <div class="tabs">${[["historico", "Histórico"], ["dados", "Dados"], ["anamnese", "Anamnese"], ["procedimentos", `Procedimentos (${p.treatments.length})`], ["agenda", `Agenda (${p.appointments.length})`], ["fotos", `Fotos (${p.photos.length})`], ["retornos", `Retornos (${p.followups.filter(f => f.status === "pendente").length})`]]
      .map(([k, l]) => `<button data-tab="${k}" class="${k === tab ? "active" : ""}">${l}</button>`).join("")}</div>
    <div id="tabBody"></div>`;
  const reload = () => ROUTES.paciente(main, id);
  $$("[data-tab]").forEach(b => b.onclick = () => { S.ptab = b.dataset.tab; reload(); });
  $("#stageSel").onchange = async e => {
    const stage = e.target.value;
    const go = async reason => { await api("POST", `/api/patients/${id}/stage`, { stage, lost_reason: reason }); reload(); };
    if (stage === "perdido") lostReason(go); else go(null);
  };
  $("#bAgendar").onclick = () => apptModal({ patient_id: p.id, patient_name: p.name, patient_phone: p.phone, starts_at: `${S.me.today}T09:00` }, reload);
  $("#waOpen")?.addEventListener("click", () => api("POST", `/api/patients/${id}/notes`, { kind: "whatsapp", text: "Conversa aberta no WhatsApp" }));
  TABS[tab]($("#tabBody"), p, reload);
};

const TABS = {
  historico(el, p, reload) {
    const KINDS = { nota: "Nota", etapa: "Funil", agenda: "Agenda", procedimento: "Procedimento", foto: "Foto", retorno: "Retorno", whatsapp: "WhatsApp", ligacao: "Ligação", integracao: "Integração", cadastro: "Cadastro", lgpd: "LGPD", aniversario: "Aniversário", reativacao: "Reativação" };
    el.innerHTML = `<div class="card"><form id="fNote" class="actions" style="align-items:flex-start">
        <select name="kind" style="width:auto"><option value="nota">Anotação</option><option value="ligacao">Ligação</option><option value="whatsapp">WhatsApp</option></select>
        <textarea name="text" placeholder="Escreva uma anotação, resumo de ligação ou combinado com o paciente" style="flex:1;min-height:42px" required></textarea>
        <button class="primary">Salvar</button></form>
      <div class="timeline" style="margin-top:10px">${p.activities.map(a => `<div class="t"><span class="when">${fmtDT(toLocal(a.created_at))}</span>
        <span class="tk k-${esc(a.kind)}">${KINDS[a.kind] || esc(a.kind)}</span><div style="flex:1;white-space:pre-wrap">${esc(a.text)}${a.user_name ? ` <span class="muted small">— ${esc(a.user_name)}</span>` : ""}</div></div>`).join("") || `<div class="empty">Sem histórico.</div>`}</div></div>`;
    $("#fNote").onsubmit = async e => { e.preventDefault(); await api("POST", `/api/patients/${p.id}/notes`, formData(e.target)); reload(); };
  },
  dados(el, p, reload) {
    el.innerHTML = `<div class="card"><div class="row">
      ${[["Nome", p.name], ["Telefone", p.phone], ["E-mail", p.email], ["Nascimento", fmtDate(p.birth_date)], ["CPF", p.cpf], ["Gênero", p.gender], ["Endereço", p.address], ["Origem", p.source], ["Campanha", p.campaign], ["Interesse", p.interest], ["Cadastro", fmtDate(p.created_at)]]
        .map(([l, v]) => `<div class="field"><label>${l}</label><div>${esc(v || "—")}</div></div>`).join("")}</div>
      <div class="field"><label>Observações</label><div style="white-space:pre-wrap">${esc(p.notes || "—")}</div></div>
      <div class="actions"><button class="primary" id="bEdit">Editar dados</button>
        ${isAdmin() ? `<span class="grow"></span><button class="danger" id="bDel">Excluir paciente (LGPD)</button>` : ""}</div></div>`;
    $("#bEdit").onclick = () => patientForm(p, reload);
    $("#bDel")?.addEventListener("click", () => {
      const m = modal("Excluir paciente", `<p>Isto apaga <b>definitivamente</b> ${esc(p.name)} com todo o histórico, agendamentos, procedimentos e fotos. Use quando o paciente pedir a exclusão dos dados (LGPD). Não dá para desfazer.</p>
        <div class="field"><label>Digite EXCLUIR para confirmar</label><input id="cf"></div><button class="danger" id="go">Excluir definitivamente</button>`);
      $("#go", m.el).onclick = async () => {
        if ($("#cf", m.el).value.trim().toUpperCase() !== "EXCLUIR") return toast("Digite EXCLUIR para confirmar", true);
        await api("DELETE", `/api/patients/${p.id}`); m.close(); toast("Paciente excluído"); location.hash = "#pacientes";
      };
    });
  },
  anamnese(el, p, reload) {
    const a = p.anamnese || {};
    el.innerHTML = `<div class="card"><form>
      <div class="row">${ANAMNESE.filter(x => x[2] === "bool").map(([k, l]) => `<label class="check"><input type="checkbox" name="${k}" ${a[k] ? "checked" : ""}> ${l}</label>`).join("")}</div><br>
      ${ANAMNESE.filter(x => x[2] === "text").map(([k, l]) => `<div class="field"><label>${l}</label><textarea name="${k}" style="min-height:50px">${esc(a[k])}</textarea></div>`).join("")}
      <p class="small muted">${a._updated ? `Atualizada em ${fmtDT(a._updated)}${a._by ? " por " + esc(a._by) : ""}.` : "Ainda não preenchida."} Itens marcados aparecem como alerta no topo da ficha.</p>
      <button class="primary">Salvar anamnese</button></form></div>`;
    $("form", el).onsubmit = async e => {
      e.preventDefault();
      const data = formData(e.target);
      data._updated =isoDate(new Date()) + "T" + new Date().toTimeString().slice(0, 5);
      data._by = S.me.user.name;
      await api("PUT", `/api/patients/${p.id}`, { ...pick(p, ["name", "phone", "email", "birth_date", "cpf", "gender", "address", "source", "campaign", "interest", "notes"]), anamnese: data });
      toast("Anamnese salva"); reload();
    };
  },
  procedimentos(el, p, reload) {
    el.innerHTML = `<div class="card"><div class="actions" style="margin-bottom:10px"><span class="grow muted small">Procedimentos entram aqui sozinhos quando o paciente comparece a um agendamento. Use o botão para lançar um atendimento feito fora da agenda.</span>
      <button class="primary" id="bAdd">+ Registrar procedimento</button></div>
      <table><tr><th>Data</th><th>Procedimento</th><th>Profissional</th><th>Obs.</th><th class="num">Valor</th><th></th></tr>
      ${p.treatments.map(t => `<tr><td>${fmtDate(t.date)}</td><td>${esc(t.procedure_name || "")}</td><td>${esc(t.professional_name || "")}</td><td class="small">${esc(t.notes || "")}</td><td class="num">${money(t.value)}</td>
        <td class="num"><button class="sm ghost danger" data-del="${t.id}" title="Remover">✕</button></td></tr>`).join("") || `<tr><td colspan="6" class="empty">Nenhum procedimento ainda.</td></tr>`}</table></div>`;
    $("#bAdd").onclick = () => {
      const m = modal("Registrar procedimento", `<form>
        <div class="row"><div class="field"><label>Procedimento *</label><select name="procedure_id" required>${options(activeProcs(), null, "—")}</select></div>
          <div class="field"><label>Data *</label><input type="date" name="date" value="${S.me.today}" required></div></div>
        <div class="row"><div class="field"><label>Profissional</label><select name="professional_id">${options(activePros(), null, "—")}</select></div>
          <div class="field"><label>Valor (R$)</label><input type="number" name="value" min="0" step="0.01" placeholder="preço de tabela"></div></div>
        <div class="field"><label>Observações (produto, lote, unidades, região…)</label><textarea name="notes"></textarea></div>
        <p class="small muted">Os lembretes de retorno e de pós-procedimento são criados automaticamente.</p>
        <button class="primary">Registrar</button></form>`);
      $("form", m.el).onsubmit = async e => {
        e.preventDefault(); const d = formData(e.target);
        await api("POST", "/api/treatments", { patient_id: p.id, procedure_id: +d.procedure_id, professional_id: d.professional_id ? +d.professional_id : null, date: d.date, value: d.value !== null ? +d.value : null, notes: d.notes });
        m.close(); toast("Procedimento registrado"); reload();
      };
    };
    $$("[data-del]", el).forEach(b => b.onclick = async () => {
      if (!(await confirmBox("Remover este registro de procedimento? Os retornos pendentes ligados a ele também saem.", "Remover"))) return;
      await api("DELETE", `/api/treatments/${b.dataset.del}`); reload();
    });
  },
  agenda(el, p, reload) {
    el.innerHTML = `<div class="card"><table><tr><th>Data</th><th>Tipo</th><th>Procedimento</th><th>Profissional</th><th>Status</th><th class="num">Valor</th></tr>
      ${p.appointments.map(a => `<tr class="click" data-id="${a.id}"><td>${fmtDT(a.starts_at)}</td><td>${KIND[a.kind]}</td><td>${esc(a.procedure_name || "")}</td><td>${esc(a.professional_name || "")}</td><td>${statusChip(a.status)}</td><td class="num">${a.price ? money(a.price) : ""}</td></tr>`).join("") || `<tr><td colspan="6" class="empty">Nenhum agendamento.</td></tr>`}</table></div>`;
    $$("tr[data-id]", el).forEach(tr => tr.onclick = () => {
      const a = p.appointments.find(x => x.id == tr.dataset.id);
      apptModal({ ...a, patient_name: p.name, patient_phone: p.phone }, reload);
    });
  },
  fotos(el, p, reload) {
    const sel = new Set();
    el.innerHTML = `<div class="card"><form id="fUp" class="actions" style="margin-bottom:14px">
        <input type="file" name="file" accept="image/*" required style="width:auto" multiple>
        <select name="label" style="width:auto"><option value="antes">Antes</option><option value="depois">Depois</option><option value="outro">Outro</option></select>
        <input type="date" name="taken_at" value="${S.me.today}" style="width:auto">
        <input name="caption" placeholder="Legenda (ex.: perfil esquerdo)" style="width:220px">
        <button class="primary">Enviar foto</button>
        <span class="grow"></span><button type="button" id="bCmp" ${p.photos.length < 2 ? "disabled" : ""}>Comparar antes e depois</button></form>
      <div class="photos">${p.photos.map(f => `<div class="photo" data-id="${f.id}"><img loading="lazy" src="${MOCK.photo(f.id)}" alt="">
        <span class="lbl chip ${f.label === "depois" ? "ok" : ""}">${f.label}</span><div class="dt">${fmtDate(f.taken_at)} ${esc(f.caption || "")}</div></div>`).join("") || `<div class="empty">Nenhuma foto. As fotos ficam só no sistema, visíveis para a equipe da clínica.</div>`}</div>
      <p class="small muted">Clique para ampliar. "Comparar" mostra a primeira foto de antes e a última de depois lado a lado; com Ctrl (ou ⌘) + clique você escolhe outras duas.</p></div>`;
    $("#fUp").onsubmit = async e => {
      e.preventDefault();
      const files = [...e.target.file.files];
      for (const file of files) {
        const fd = new FormData();
        fd.append("file", file); fd.append("label", e.target.label.value); fd.append("taken_at", e.target.taken_at.value); fd.append("caption", e.target.caption.value);
        await api("POST", `/api/patients/${p.id}/photos`, fd);
      }
      toast(files.length > 1 ? `${files.length} fotos enviadas` : "Foto enviada"); reload();
    };
    $$(".photo", el).forEach(ph => ph.onclick = e => {
      const id = ph.dataset.id;
      if (e.ctrlKey || e.metaKey) {
        sel.has(id) ? sel.delete(id) : sel.add(id);
        if (sel.size > 2) sel.delete([...sel][0]);
        $$(".photo", el).forEach(x => x.classList.toggle("sel", sel.has(x.dataset.id)));
        return;
      }
      const f = p.photos.find(x => x.id == id);
      const m = modal(`${f.label} · ${fmtDate(f.taken_at)}`, `<img src="${MOCK.photo(id)}" style="width:100%;border-radius:8px">
        <p>${esc(f.caption || "")}</p><button class="danger sm" id="del">Excluir foto</button>`, { wide: true });
      $("#del", m.el).onclick = async () => { if (!(await confirmBox("Excluir esta foto?", "Excluir"))) return; await api("DELETE", `/api/photos/${id}`); m.close(); reload(); };
    });
    $("#bCmp").onclick = () => {
      const byDate = [...p.photos].sort((x, y) => x.taken_at.localeCompare(y.taken_at));
      const pair = sel.size === 2 ? [...sel].map(id => p.photos.find(x => x.id == id))
        : [byDate.find(f => f.label === "antes") || byDate[0], [...byDate].reverse().find(f => f.label === "depois") || byDate[byDate.length - 1]];
      const [a, b] = pair.sort((x, y) => x.taken_at.localeCompare(y.taken_at));
      modal("Antes e depois", `<div class="compare">${[a, b].map(f => `<div><img src="${MOCK.photo(f.id)}"><div class="small muted">${f.label} · ${fmtDate(f.taken_at)} ${esc(f.caption || "")}</div></div>`).join("")}</div>`, { wide: true });
    };
  },
  retornos(el, p, reload) {
    el.innerHTML = `<div class="card"><div class="actions" style="margin-bottom:10px"><span class="grow muted small">Lembretes de retorno são criados a partir do intervalo de cada procedimento (Ajustes → Procedimentos).</span>
      <button class="primary" id="bFu">+ Novo lembrete</button></div>
      ${p.followups.map(f => fuItem({ ...f, patient_name: p.name, patient_phone: p.phone, patient_id: p.id }, false)).join("") || `<div class="empty">Nenhum lembrete.</div>`}</div>`;
    bindFu(el, reload);
    $("#bFu").onclick = () => {
      const m = modal("Novo lembrete", `<form>
        <div class="row"><div class="field"><label>Tipo</label><select name="kind">${Object.entries(FU_KIND).map(([k, v]) => `<option value="${k}" ${k === "personalizado" ? "selected" : ""}>${v}</option>`).join("")}</select></div>
        <div class="field"><label>Data</label><input type="date" name="due_date" value="${addDays(S.me.today, 30)}" required></div></div>
        <div class="field"><label>O que fazer</label><input name="note" placeholder="Ex.: oferecer pacote de limpeza de pele"></div>
        <button class="primary">Criar</button></form>`);
      $("form", m.el).onsubmit = async e => { e.preventDefault(); await api("POST", "/api/followups", { patient_id: p.id, ...formData(e.target) }); m.close(); reload(); };
    };
  },
};
function pick(o, keys) { const r = {}; keys.forEach(k => r[k] = o[k]); return r; }
// datas do servidor em UTC (created_at) → horário local do navegador
function toLocal(utc) { const d = new Date(utc + "Z"); return `${isoDate(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}`; }

// ------------------------------------------------------------------ retornos e pós-venda
function fuItem(f, showName = true) {
  const overdue = f.status === "pendente" && f.due_date < S.me.today;
  const due = f.due_date === S.me.today ? "hoje" : fmtDate(f.due_date);
  const tpl = { retorno: "retorno", pos_procedimento: "pos_procedimento", reativacao: "reativacao" }[f.kind] || "retorno";
  return `<div class="list-item" data-fu="${f.id}">
    <div class="info">${showName ? `<a href="#paciente-${f.patient_id}"><b>${esc(f.patient_name)}</b></a>` : ""}
      <span class="small">${FU_KIND[f.kind]}${f.procedure_name ? " · " + esc(f.procedure_name) : ""}${f.note ? " · " + esc(f.note) : ""}</span></div>
    <span class="chip ${f.status !== "pendente" ? "gray" : overdue ? "bad" : f.due_date === S.me.today ? "warn" : ""}">${f.status === "pendente" ? (overdue ? "atrasado · " : "") + due : f.status}</span>
    ${f.status === "pendente" ? `${waBtn(f.patient_phone, tpl, { nome: f.patient_name, procedimento: f.procedure_name || "procedimento" })}
      <button class="sm" data-act="feito">Feito</button><button class="sm" data-act="adiar" title="Adiar 7 dias">+7d</button><button class="sm ghost" data-act="ignorado" title="Ignorar">✕</button>`
      : `<button class="sm ghost" data-act="pendente">Reabrir</button>`}</div>`;
}
function bindFu(el, reload) {
  $$("[data-fu] [data-act]", el).forEach(b => b.onclick = async () => {
    const id = b.closest("[data-fu]").dataset.fu, act = b.dataset.act;
    const body = act === "adiar" ? { status: "pendente", due_date: addDays(S.me.today, 7) } : { status: act };
    await api("POST", `/api/followups/${id}/status`, body);
    reload();
  });
}

ROUTES.retornos = async (main) => {
  const d = await api("GET", "/api/followups/overview");
  const badge = $("#fuBadge");
  const due = d.followups.filter(f => f.due_date <= d.today).length;
  if (badge) { badge.textContent = due; badge.classList.toggle("hidden", !due); }
  main.innerHTML = `<div class="top"><h1 class="grow">Retornos e pós-venda</h1></div>
    <p class="muted" style="margin-top:-8px">Tarefas do dia para trazer o paciente de volta. O botão WhatsApp abre a conversa com a mensagem pronta (edite os textos em Ajustes).</p>
    <div class="grid g2">
      <div class="card"><h2>Confirmar agendamentos de amanhã (${d.confirm.length})</h2>
        ${d.confirm.map(a => `<div class="list-item"><b style="width:46px">${a.starts_at.slice(11, 16)}</b>
          <div class="info"><a href="#paciente-${a.patient_id}"><b>${esc(a.patient_name)}</b></a><span class="small muted">${esc(a.procedure_name || KIND[a.kind])}${a.professional_name ? " · " + esc(a.professional_name) : ""}</span></div>
          ${waBtn(a.patient_phone, "confirmacao", { nome: a.patient_name, data: fmtDate(a.starts_at), hora: a.starts_at.slice(11, 16), procedimento: a.procedure_name || KIND[a.kind], profissional: a.professional_name || "nossa equipe" })}
          <button class="sm" data-confirm="${a.id}">Confirmou</button></div>`).join("") || `<div class="empty">Nada para confirmar.</div>`}</div>
      <div class="card"><h2>Retornos e pós-procedimento (${d.followups.length})</h2>
        ${d.followups.map(f => fuItem(f)).join("") || `<div class="empty">Nenhum retorno nos próximos 7 dias.</div>`}</div>
      <div class="card"><h2>Aniversariantes da semana (${d.birthdays.length})</h2>
        ${d.birthdays.map(b => `<div class="list-item"><div class="info"><a href="#paciente-${b.id}"><b>${esc(b.name)}</b></a>
          <span class="small muted">${b.days === 0 ? "hoje" : b.days < 0 ? "ontem" : `em ${b.days} dia(s)`} · faz ${b.age} anos</span></div>
          ${b.sent ? `<span class="chip ok">enviado</span>` : `${waBtn(b.phone, "aniversario", { nome: b.name })}<button class="sm" data-sent="aniversario" data-p="${b.id}">Enviado</button>`}</div>`).join("") || `<div class="empty">Nenhum aniversário nos próximos 7 dias.</div>`}</div>
      <div class="card"><h2>Pacientes sumidos (${d.inactive.length})</h2>
        <p class="small muted" style="margin-top:-6px">Sem procedimento há mais de ${S.me.settings.inactive_days} dias e sem horário marcado.</p>
        ${d.inactive.map(i => `<div class="list-item"><div class="info"><a href="#paciente-${i.id}"><b>${esc(i.name)}</b></a>
          <span class="small muted">Última visita ${fmtDate(i.last_visit)}${i.procedure_name ? " · " + esc(i.procedure_name) : ""}</span></div>
          ${waBtn(i.phone, "reativacao", { nome: i.name, procedimento: i.procedure_name })}<button class="sm" data-sent="reativacao" data-p="${i.id}">Contatado</button></div>`).join("") || `<div class="empty">Ninguém sumido. Ótimo!</div>`}</div>
    </div>`;
  bindFu(main, route);
  $$("[data-confirm]").forEach(b => b.onclick = async () => { await api("POST", `/api/appointments/${b.dataset.confirm}/status`, { status: "confirmado" }); route(); });
  $$("[data-sent]").forEach(b => b.onclick = async () => {
    const text = b.dataset.sent === "aniversario" ? "Mensagem de aniversário enviada" : "Mensagem de reativação enviada";
    await api("POST", `/api/patients/${b.dataset.p}/notes`, { kind: b.dataset.sent, text }); route();
  });
};

// ------------------------------------------------------------------ médicos
const DOW = ["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb"];
const COUNCILS = ["CRM", "CRO", "COREN", "CRBM", "CREFITO", "CRF", "CRN"];
const UFS = "AC AL AP AM BA CE DF ES GO MA MT MS MG PA PB PR PE PI RJ RN RS RO RR SC SP SE TO".split(" ");
const councilText = p => p.council ? `${p.council}-${p.council_uf} ${p.council_number || "—"}${p.rqe ? ` · RQE ${p.rqe}` : ""}` : "Sem conselho de classe";
function daysText(days) {
  if (!days?.length) return "Sem dias definidos";
  const s = [...days].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7));
  return s.map(d => DOW[d]).join(", ");
}

ROUTES.medicos = async (main) => {
  await loadMe();
  const stats = await api("GET", `/api/professionals/stats?month=${S.me.today.slice(0, 7)}`);
  const st = id => stats.find(s => s.id === id) || {};
  const procName = id => S.me.procedures.find(p => p.id === id)?.name;
  const pros = S.me.professionals;
  const active = pros.filter(p => p.active).length;
  main.innerHTML = `<div class="top"><div class="grow"><h1>Médicos e profissionais</h1>
      <div class="muted small" style="margin-top:4px">${active} ativo(s) · números de ${new Date(S.me.today + "T12:00").toLocaleDateString("pt-BR", { month: "long", year: "numeric" })}</div></div>
      <input id="dq" placeholder="Buscar por nome ou especialidade" style="max-width:260px">
      ${isAdmin() ? `<button class="primary" id="newDoc">+ Novo médico</button>` : ""}</div>
    <div class="docs">${pros.map(p => {
      const s = st(p.id);
      return `<div class="card doc ${p.active ? "" : "inactive"}" data-id="${p.id}" data-search="${esc((p.name + " " + p.specialty).toLowerCase())}">
        <div class="doc-head"><div class="avatar" style="background:${esc(p.color)}22;color:${esc(p.color)}">${esc(initials(p.name.replace(/^dra?\.?\s+/i, "")))}</div>
          <div style="flex:1;min-width:0"><h2 style="margin:0">${esc(p.name)}</h2>
            <div class="muted">${esc(p.specialty || "Especialidade não informada")}</div>
            <div class="small" style="margin-top:2px">${esc(councilText(p))}</div></div>
          ${p.active ? "" : `<span class="chip gray">Inativo</span>`}</div>
        <dl class="doc-info">
          <dt>Atende</dt><dd>${esc(daysText(p.days))} · ${esc(p.start)}–${esc(p.end)}</dd>
          <dt>Contato</dt><dd>${esc([p.phone, p.email].filter(Boolean).join(" · ") || "—")}</dd>
          <dt>Realiza</dt><dd>${(p.procedure_ids || []).map(id => procName(id)).filter(Boolean).map(n => `<span class="chip gray">${esc(n)}</span>`).join(" ") || "—"}</dd>
        </dl>
        ${p.bio ? `<p class="doc-bio">${esc(p.bio)}</p>` : ""}
        <div class="doc-stats"><div><b>${s.appointments ?? 0}</b><span>agendamentos</span></div><div><b>${money(s.revenue)}</b><span>faturado</span></div>
          <div><b>${money(s.commission_value)}</b><span>repasse (${p.commission || 0}%)</span></div></div>
        <div class="small muted">${s.next ? `Próximo: <b>${fmtDT(s.next.starts_at)}</b> · ${esc(s.next.patient_name)}` : "Nenhum horário marcado"}</div>
        <div class="actions" style="margin-top:12px"><button class="sm" data-agenda>Ver agenda</button>${isAdmin() ? `<button class="sm" data-edit>Editar</button>` : ""}</div>
      </div>`;
    }).join("")}</div>`;
  $("#dq").oninput = e => { const q = e.target.value.toLowerCase(); $$(".doc").forEach(d => d.classList.toggle("hidden", !d.dataset.search.includes(q))); };
  $("#newDoc")?.addEventListener("click", () => doctorForm({}));
  $$(".doc").forEach(d => {
    const p = pros.find(x => x.id == d.dataset.id);
    $("[data-agenda]", d).onclick = () => { S.cal = { view: "semana", date: S.me.today, pro: String(p.id) }; location.hash = "#agenda"; };
    $("[data-edit]", d)?.addEventListener("click", () => doctorForm(p));
  });
};

function doctorForm(p) {
  const days = p.days || [1, 2, 3, 4, 5], procs = p.procedure_ids || [];
  const m = modal(p.id ? `Editar ${p.name}` : "Novo médico ou profissional", `<form>
    <div class="row"><div class="field"><label>Nome *</label><input name="name" required value="${esc(p.name)}" placeholder="Ex.: Dra. Ana Souza"></div>
      <div class="field"><label>Especialidade</label><input name="specialty" value="${esc(p.specialty)}" list="specs" placeholder="Ex.: Dermatologista">
      <datalist id="specs">${["Dermatologista", "Cirurgião plástico", "Médico(a) esteta", "Biomédico(a) esteta", "Dentista (harmonização)", "Esteticista", "Nutricionista", "Fisioterapeuta dermatofuncional"].map(s => `<option value="${s}">`).join("")}</datalist></div></div>
    <div class="row"><div class="field"><label>Conselho</label><select name="council">${COUNCILS.map(c => `<option ${c === (p.council ?? "CRM") ? "selected" : ""}>${c}</option>`).join("")}<option value="" ${p.council === "" ? "selected" : ""}>Nenhum</option></select></div>
      <div class="field"><label>Número</label><input name="council_number" value="${esc(p.council_number)}" inputmode="numeric"></div>
      <div class="field"><label>UF</label><select name="council_uf">${UFS.map(u => `<option ${u === (p.council_uf || "SP") ? "selected" : ""}>${u}</option>`).join("")}</select></div>
      <div class="field"><label>RQE (especialista)</label><input name="rqe" value="${esc(p.rqe)}"></div></div>
    <div class="row"><div class="field"><label>Telefone / WhatsApp</label><input name="phone" value="${esc(p.phone)}"></div>
      <div class="field"><label>E-mail</label><input name="email" type="email" value="${esc(p.email)}"></div></div>
    <div class="field"><label>Dias de atendimento</label><div class="daypick">${[1, 2, 3, 4, 5, 6, 0].map(d => `<label class="check"><input type="checkbox" name="day" value="${d}" ${days.includes(d) ? "checked" : ""}> ${DOW[d]}</label>`).join("")}</div></div>
    <div class="row"><div class="field"><label>Início</label><input type="time" name="start" value="${esc(p.start || "08:00")}"></div>
      <div class="field"><label>Fim</label><input type="time" name="end" value="${esc(p.end || "18:00")}"></div>
      <div class="field"><label>Repasse (%)</label><input type="number" name="commission" min="0" max="100" value="${p.commission ?? 0}"></div>
      <div class="field"><label>Cor na agenda</label><input type="color" name="color" value="${esc(p.color || "#0b7a5c")}" style="padding:2px;height:38px"></div></div>
    <div class="field"><label>Procedimentos que realiza</label><div class="daypick">${activeProcs().map(x => `<label class="check"><input type="checkbox" name="proc" value="${x.id}" ${procs.includes(x.id) ? "checked" : ""}> ${esc(x.name)}</label>`).join("")}</div></div>
    <div class="field"><label>Apresentação (aparece para a equipe)</label><textarea name="bio" placeholder="Formação, áreas de atuação, observações para a recepção">${esc(p.bio)}</textarea></div>
    <label class="check"><input type="checkbox" name="active" ${p.active !== 0 ? "checked" : ""}> Ativo (aparece na agenda)</label><br>
    <button class="primary">${p.id ? "Salvar" : "Cadastrar"}</button></form>`, { wide: true });
  $("form", m.el).onsubmit = async e => {
    e.preventDefault();
    const f = e.target, d = formData(f);
    if (d.start && d.end && d.start >= d.end) return toast("O horário de fim precisa ser depois do início", true);
    const body = { ...d, days: $$("[name=day]:checked", f).map(x => +x.value), procedure_ids: $$("[name=proc]:checked", f).map(x => +x.value) };
    delete body.day; delete body.proc;
    if (p.id) await api("PUT", `/api/professionals/${p.id}`, body); else await api("POST", "/api/professionals", body);
    m.close(); toast(p.id ? "Cadastro atualizado" : "Profissional cadastrado"); route();
  };
}

// ------------------------------------------------------------------ WhatsApp
function waTime(utc) {
  const l = toLocal(utc);
  if (l.slice(0, 10) === S.me.today) return l.slice(11, 16);
  if (l.slice(0, 10) === addDays(S.me.today, -1)) return "ontem";
  return fmtDate(l).slice(0, 5);
}
function dayLabel(d) {
  if (d === S.me.today) return "Hoje";
  if (d === addDays(S.me.today, -1)) return "Ontem";
  return fmtDate(d);
}

function waConnect(main) {
  main.innerHTML = `<div class="top"><h1>WhatsApp</h1></div>
    <div class="card wa-connect">
      <div class="wa-connect-icon">${icon("whatsapp")}</div>
      <div><h2 style="font-size:22px">Conecte o WhatsApp da clínica</h2>
        <p>Converse com pacientes e leads sem sair do CRM. Cada conversa fica ligada à ficha do paciente, quem chega pelo WhatsApp entra no funil, e os botões de WhatsApp do sistema abrem aqui com a mensagem pronta.</p>
        <ol><li>Clique em <b>Conectar WhatsApp</b>.</li><li>Entre com a conta comercial da clínica na janela oficial da Meta.</li><li>Escolha o número e confirme com o código recebido por SMS.</li></ol>
        <button class="primary" id="bConn">Conectar WhatsApp</button>
        <p class="small muted" style="margin-top:14px">Protótipo: a conexão é simulada. No sistema real ela usa a API oficial do WhatsApp Business, sem risco de bloqueio do número.</p></div>
    </div>`;
  $("#bConn").onclick = () => {
    const m = modal("Conectar WhatsApp", `<div id="st1"><p class="muted">Número de WhatsApp da clínica (o mesmo que os pacientes já usam).</p>
        <div class="field"><label>Número com DDD</label><input id="wNum" value="(11) 99123-4567" inputmode="tel"></div>
        <button class="primary" id="go1">Enviar código por SMS</button></div>
      <div id="st2" class="hidden"><p class="muted">Digite o código de 6 dígitos enviado para <b id="wNumTxt"></b>. No protótipo, qualquer código serve.</p>
        <div class="field"><label>Código</label><input id="wCode" inputmode="numeric" maxlength="6" placeholder="000000" style="letter-spacing:.3em;font-size:20px;max-width:180px"></div>
        <button class="primary" id="go2">Confirmar e conectar</button></div>
      <div id="st3" class="hidden" style="text-align:center;padding:20px 0"><div class="spinner"></div><p>Conectando e sincronizando as conversas…</p></div>`);
    $("#go1", m.el).onclick = () => {
      const n = $("#wNum", m.el).value.trim();
      if (n.replace(/\D/g, "").length < 10) return toast("Informe o número com DDD", true);
      $("#wNumTxt", m.el).textContent = n; $("#st1", m.el).classList.add("hidden"); $("#st2", m.el).classList.remove("hidden"); $("#wCode", m.el).focus();
    };
    $("#go2", m.el).onclick = async () => {
      if ($("#wCode", m.el).value.replace(/\D/g, "").length !== 6) return toast("Digite os 6 dígitos do código", true);
      $("#st2", m.el).classList.add("hidden"); $("#st3", m.el).classList.remove("hidden");
      await new Promise(r => setTimeout(r, 1400));
      await api("POST", "/api/whatsapp/connect", { number: $("#wNum", m.el).value.trim() });
      m.close(); toast("WhatsApp conectado"); await waBadge();
      const p = S.waPending; S.waPending = null;
      if (p) return openChat(p.phone, p.text, p.name);
      route();
    };
  };
}

ROUTES.whatsapp = async (main, arg) => {
  const w = await api("GET", "/api/whatsapp");
  if (!w.connected) return waConnect(main);
  S.wa = S.wa || { q: "", filter: "" };
  let current = arg ? +arg : null;
  main.innerHTML = `<div class="top"><h1 class="grow">WhatsApp</h1>
      <span class="chip ok">Conectado · ${esc(w.number)}</span>
      <button id="bSim" title="Ferramenta de apresentação: simula uma mensagem chegando de um novo contato">Simular novo contato</button>
      <button class="ghost" id="bDisc">Desconectar</button></div>
    <div class="wa-box ${current ? "has-chat" : ""}">
      <div class="wa-list"><div class="wa-search"><input id="wq" placeholder="Buscar conversa" value="${esc(S.wa.q)}">
        <div class="wa-filters">${[["", "Todas"], ["unread", "Não lidas"], ["leads", "Leads"]].map(([k, l]) => `<button class="sm ${S.wa.filter === k ? "on" : ""}" data-f="${k}">${l}</button>`).join("")}</div></div>
        <div id="wItems"></div></div>
      <div class="wa-chat" id="wChat"></div></div>`;

  const drawList = async () => {
    const chats = await api("GET", `/api/whatsapp/chats?q=${encodeURIComponent(S.wa.q)}&filter=${S.wa.filter}`);
    $("#wItems").innerHTML = chats.map(c => `<a class="wa-item ${c.id === current ? "on" : ""}" href="#whatsapp-${c.id}">
        <div class="avatar sm">${esc(initials(c.name))}</div>
        <div class="wa-item-main"><div class="wa-item-top"><b>${esc(c.name)}</b><span class="small ${c.unread ? "wa-new" : "muted"}">${waTime(c.last_at)}</span></div>
          <div class="wa-item-top"><span class="wa-prev">${c.last_dir === "out" ? "Você: " : ""}${esc(c.last_text)}</span>
          ${c.unread ? `<span class="wa-count">${c.unread}</span>` : c.stage === "novo" ? `<span class="chip" style="font-size:11px">lead novo</span>` : ""}</div></div></a>`).join("")
      || `<div class="empty">Nenhuma conversa${S.wa.q || S.wa.filter ? " com esse filtro" : ""}.</div>`;
  };

  const drawChat = async () => {
    const box = $("#wChat");
    if (!current) { box.innerHTML = `<div class="wa-empty">${icon("whatsapp")}<p>Escolha uma conversa à esquerda.<br><span class="small muted">Use "Simular novo contato" para mostrar um lead chegando pelo WhatsApp e entrando no funil.</span></p></div>`; return; }
    const c = await api("GET", `/api/whatsapp/chats/${current}`);
    waBadge(); drawList();
    let lastDay = "";
    const msgs = c.messages.map(m => {
      const l = toLocal(m.at), d = l.slice(0, 10);
      const sep = d !== lastDay ? `<div class="wa-day"><span>${dayLabel(d)}</span></div>` : "";
      lastDay = d;
      return `${sep}<div class="msg ${m.dir}"><div class="bubble">${esc(m.text).replace(/\n/g, "<br>")}
        <span class="meta">${m.dir === "out" && m.by ? esc(m.by.split(" ")[0]) + " · " : ""}${l.slice(11, 16)}${m.dir === "out" ? ` <span class="tick ${m.status === "lida" ? "read" : ""}">✓✓</span>` : ""}</span></div></div>`;
    }).join("");
    const vars = { nome: c.name, procedimento: c.next?.procedure_name || c.interest || "seu procedimento",
      data: c.next ? fmtDate(c.next.starts_at) : "", hora: c.next ? c.next.starts_at.slice(11, 16) : "", profissional: c.next?.professional_name || "nossa equipe" };
    const T = { lead: "Primeiro contato", confirmacao: "Confirmação de horário", retorno: "Retorno", pos_procedimento: "Pós-procedimento", aniversario: "Aniversário", reativacao: "Reativação" };
    box.innerHTML = `<div class="wa-head">
        <button class="ghost wa-back" id="wBack" title="Voltar">‹</button>
        <div class="avatar sm">${esc(initials(c.name))}</div>
        <div style="flex:1;min-width:0"><b>${esc(c.name)}</b> ${c.stage ? stageChip(c.stage) : `<span class="chip gray">Não cadastrado</span>`}
          <div class="small muted">${esc(c.phone)}${c.next ? ` · Próximo horário: <b>${fmtDT(c.next.starts_at)}</b> (${esc(c.next.procedure_name || KIND[c.next.kind])})` : ""}</div></div>
        <div class="actions">${c.patient_id ? `<a class="btn sm" href="#paciente-${c.patient_id}">Ver ficha</a><button class="sm primary" id="wAg">Agendar</button>`
          : `<button class="sm primary" id="wLead">Cadastrar como lead</button>`}</div></div>
      <div class="wa-msgs" id="wMsgs">${msgs || `<div class="empty">Nenhuma mensagem ainda. Escreva abaixo para começar.</div>`}</div>
      <form class="wa-compose" id="wForm">
        <select id="wTpl" title="Mensagens prontas (editáveis em Ajustes)"><option value="">Mensagem pronta…</option>${Object.entries(T).map(([k, l]) => `<option value="${k}">${l}</option>`).join("")}</select>
        <textarea id="wText" rows="1" placeholder="Escreva uma mensagem (Enter envia, Shift+Enter quebra linha)"></textarea>
        <button class="primary" id="wSend">Enviar</button></form>`;
    const msgsEl = $("#wMsgs"); msgsEl.scrollTop = msgsEl.scrollHeight;
    const ta = $("#wText");
    if (S.waDraft && S.waDraft.id === current) { ta.value = S.waDraft.text; S.waDraft = null; }
    const grow = () => { ta.style.height = "auto"; ta.style.height = Math.min(140, ta.scrollHeight) + "px"; };
    grow(); ta.oninput = grow; ta.focus();
    $("#wTpl").onchange = e => { if (e.target.value) { ta.value = fillTemplate(e.target.value, vars); grow(); ta.focus(); } e.target.value = ""; };
    ta.onkeydown = e => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); $("#wForm").requestSubmit(); } };
    $("#wBack").onclick = () => { location.hash = "#whatsapp"; };
    $("#wAg")?.addEventListener("click", () => apptModal({ patient_id: c.patient_id, patient_name: c.name, patient_phone: c.phone, starts_at: `${S.me.today}T09:00` }, drawChat));
    $("#wLead")?.addEventListener("click", async () => { await api("POST", `/api/whatsapp/chats/${c.id}/lead`, {}); toast("Lead criado no funil (Novo lead)"); drawChat(); });
    $("#wForm").onsubmit = async e => {
      e.preventDefault();
      const text = ta.value.trim();
      if (!text) return;
      await api("POST", `/api/whatsapp/chats/${c.id}/messages`, { text });
      const chatId = c.id;
      await drawChat();
      // protótipo: o paciente "responde" depois de alguns segundos
      setTimeout(async () => {
        const r = await api("POST", `/api/whatsapp/chats/${chatId}/reply`);
        if (!r) return;
        if (S.page === "whatsapp" && current === chatId) drawChat(); else waBadge();
      }, 2600);
    };
  };

  let t;
  $("#wq").oninput = e => { S.wa.q = e.target.value; clearTimeout(t); t = setTimeout(drawList, 200); };
  $$("[data-f]").forEach(b => b.onclick = () => { S.wa.filter = b.dataset.f; $$("[data-f]").forEach(x => x.classList.toggle("on", x === b)); drawList(); });
  $("#bDisc").onclick = async () => {
    if (!(await confirmBox("Desconectar o WhatsApp do CRM? As conversas continuam salvas e voltam ao conectar de novo.", "Desconectar"))) return;
    await api("POST", "/api/whatsapp/disconnect"); await waBadge(); route();
  };
  $("#bSim").onclick = async () => {
    const r = await api("POST", "/api/whatsapp/simulate-incoming");
    toast(`Nova mensagem de ${r.name}: lead criado no funil`);
    await waBadge(); drawList();
  };
  await drawList();
  await drawChat();
};

// ------------------------------------------------------------------ ajustes (administrador)
ROUTES.config = async (main) => {
  if (!isAdmin()) { main.innerHTML = `<p>Apenas administradores.</p>`; return; }
  await loadMe();
  const s = S.me.settings;
  const [users, key] = await Promise.all([api("GET", "/api/users"), api("GET", "/api/settings/api-key")]);
  const T = { confirmacao: "Confirmação de horário", retorno: "Retorno", pos_procedimento: "Pós-procedimento", aniversario: "Aniversário", reativacao: "Reativação de sumidos", lead: "Primeiro contato com lead" };
  main.innerHTML = `<div class="top"><h1>Ajustes da clínica</h1></div>
  <div class="grid g2">
    <div class="card"><h2>Clínica</h2><form id="fClinic">
      <div class="field"><label>Nome da clínica</label><input name="clinic_name" value="${esc(s.clinic_name)}"></div>
      <div class="row"><div class="field"><label>Paciente sumido após (dias)</label><input type="number" name="inactive_days" min="30" value="${s.inactive_days}"></div>
        <div class="field"><label>Contato pós-procedimento (dias depois, 0 = não)</label><input type="number" name="posprocedure_days" min="0" value="${s.posprocedure_days}"></div></div>
      <div class="field"><label>Fuso horário</label><input name="timezone" value="${esc(s.timezone)}"></div>
      <div class="field"><label>Origens de leads (uma por linha)</label><textarea name="sources">${esc(s.sources.join("\n"))}</textarea></div>
      <div class="field"><label>Motivos de perda (um por linha)</label><textarea name="lost_reasons">${esc(s.lost_reasons.join("\n"))}</textarea></div>
      <button class="primary">Salvar</button></form></div>
    <div class="card"><h2>Mensagens de WhatsApp</h2><form id="fTpl">
      <p class="small muted">Use {nome}, {clinica}, {procedimento}, {data}, {hora} e {profissional}. Com o WhatsApp conectado, elas abrem prontas na conversa dentro do CRM; a recepção revisa e envia.</p>
      ${Object.entries(T).map(([k, l]) => `<div class="field"><label>${l}</label><textarea name="${k}" style="min-height:56px">${esc(s.templates[k])}</textarea></div>`).join("")}
      <button class="primary">Salvar mensagens</button></form></div>
    <div class="card" style="grid-column:1/-1"><h2>Procedimentos</h2>
      <p class="small muted">O <b>retorno</b> é o intervalo para chamar o paciente de novo (ex.: toxina 120 dias). 0 = sem retorno automático.</p>
      <table id="tProc"><tr><th>Nome</th><th>Duração (min)</th><th>Preço (R$)</th><th>Retorno (dias)</th><th>Ativo</th><th></th></tr>
      ${S.me.procedures.map(p => procRow(p)).join("")}${procRow({})}</table></div>
    <div class="card"><h2>Médicos e profissionais</h2>
      <p class="muted">O cadastro dos profissionais (conselho, contato, dias de atendimento, procedimentos e repasse) fica na aba Médicos.</p>
      <a class="btn" href="#medicos">Abrir Médicos</a></div>
    <div class="card"><h2>Equipe (acessos)</h2>
      <p class="small muted">Administrador: tudo. Recepção e profissional: funil, agenda, pacientes e retornos, sem os ajustes.</p>
      <table id="tUsers"><tr><th>Nome</th><th>E-mail</th><th>Perfil</th><th>Ativo</th><th></th></tr>
      ${users.map(u => `<tr><td>${esc(u.name)}</td><td>${esc(u.email)}</td><td>${{ admin: "Administrador", recepcao: "Recepção", profissional: "Profissional" }[u.role]}</td><td>${u.active ? "sim" : "não"}</td><td><button class="sm" data-user="${u.id}">Editar</button></td></tr>`).join("")}</table>
      <button class="primary" id="bUser" style="margin-top:10px">+ Novo acesso</button></div>
    <div class="card" style="grid-column:1/-1"><h2>Integração: receber leads automaticamente</h2>
      <p class="small muted">O chatbot de WhatsApp, o site ou um formulário de anúncio podem criar leads no funil com uma chamada. Telefones já cadastrados não duplicam: viram uma anotação no histórico.</p>
      <div class="field"><label>Chave da clínica</label><div class="actions"><input readonly value="${esc(key.api_key)}" id="apiKey" style="flex:1;font-family:monospace"><button id="bRot">Gerar nova chave</button></div></div>
      <pre style="background:#f3f2f8;padding:12px;border-radius:8px;overflow:auto;font-size:12px">POST ${location.origin}/api/public/leads
X-Api-Key: (chave acima)
Content-Type: application/json

{"name": "Maria Souza", "phone": "11999998888", "source": "WhatsApp", "campaign": "Botox Dezembro", "interest": "Toxina botulínica"}</pre></div>
  </div>`;
  const lines = v => (v || "").split("\n").map(x => x.trim()).filter(Boolean);
  $("#fClinic").onsubmit = async e => {
    e.preventDefault(); const d = formData(e.target);
    await api("PUT", "/api/settings", { clinic_name: d.clinic_name, timezone: d.timezone, inactive_days: +d.inactive_days, posprocedure_days: +d.posprocedure_days, sources: lines(d.sources), lost_reasons: lines(d.lost_reasons) });
    toast("Salvo"); await loadMe(); $(".brand small").textContent = S.me.settings.clinic_name;
  };
  $("#fTpl").onsubmit = async e => { e.preventDefault(); await api("PUT", "/api/settings", { templates: formData(e.target) }); toast("Mensagens salvas"); await loadMe(); };
  $$("#tProc [data-save]").forEach(b => b.onclick = async () => {
    const tr = b.closest("tr"); const d = formData(tr);
    const body = { name: d.name, duration_min: +d.duration_min || 60, price: +d.price || 0, return_days: +d.return_days || 0, active: d.active };
    if (!body.name) return toast("Informe o nome", true);
    if (tr.dataset.id) await api("PUT", `/api/procedures/${tr.dataset.id}`, body); else await api("POST", "/api/procedures", body);
    toast("Procedimento salvo"); route();
  });
  const userForm = (u = {}) => {
    const m = modal(u.id ? "Editar acesso" : "Novo acesso", `<form>
      <div class="field"><label>Nome</label><input name="name" required value="${esc(u.name)}"></div>
      <div class="field"><label>E-mail (login)</label><input name="email" type="email" required value="${esc(u.email)}"></div>
      <div class="row"><div class="field"><label>Perfil</label><select name="role">${[["recepcao", "Recepção"], ["profissional", "Profissional"], ["admin", "Administrador"]].map(([k, l]) => `<option value="${k}" ${k === u.role ? "selected" : ""}>${l}</option>`).join("")}</select></div>
        <div class="field"><label>${u.id ? "Nova senha (opcional)" : "Senha (mín. 6)"}</label><input name="password" type="password" ${u.id ? "" : "required"} minlength="6" autocomplete="new-password"></div></div>
      <label class="check"><input type="checkbox" name="active" ${u.active !== 0 ? "checked" : ""}> Acesso ativo</label><br>
      <button class="primary">Salvar</button></form>`);
    $("form", m.el).onsubmit = async e => {
      e.preventDefault(); const d = formData(e.target);
      if (u.id) await api("PUT", `/api/users/${u.id}`, d); else await api("POST", "/api/users", d);
      m.close(); toast("Acesso salvo"); route();
    };
  };
  $("#bUser").onclick = () => userForm();
  $$("[data-user]").forEach(b => b.onclick = () => userForm(users.find(u => u.id == b.dataset.user)));
  $("#bRot").onclick = async () => {
    if (!(await confirmBox("Gerar uma nova chave? Integrações que usam a chave atual param de funcionar até serem atualizadas.", "Gerar nova chave"))) return;
    const r = await api("POST", "/api/settings/api-key"); $("#apiKey").value = r.api_key; toast("Nova chave gerada");
  };
};
function procRow(p) {
  return `<tr data-id="${p.id || ""}"><td><input name="name" value="${esc(p.name)}" placeholder="${p.id ? "" : "Novo procedimento"}"></td>
    <td><input type="number" name="duration_min" value="${p.duration_min ?? 60}" min="5" step="5" style="width:90px"></td>
    <td><input type="number" name="price" value="${p.price ?? 0}" min="0" step="0.01" style="width:110px"></td>
    <td><input type="number" name="return_days" value="${p.return_days ?? 0}" min="0" style="width:90px"></td>
    <td><input type="checkbox" name="active" ${p.active !== 0 ? "checked" : ""} style="width:auto"></td>
    <td><button class="sm ${p.id ? "" : "primary"}" data-save>${p.id ? "Salvar" : "Adicionar"}</button></td></tr>`;
}
function proRow(p) {
  return `<tr data-id="${p.id || ""}"><td><input name="name" value="${esc(p.name)}" placeholder="${p.id ? "" : "Novo profissional"}"></td>
    <td><input name="specialty" value="${esc(p.specialty)}"></td>
    <td><input type="color" name="color" value="${esc(p.color || "#0b7a5c")}" style="width:46px;padding:2px"></td>
    <td><input type="checkbox" name="active" ${p.active !== 0 ? "checked" : ""} style="width:auto"></td>
    <td><button class="sm ${p.id ? "" : "primary"}" data-save>${p.id ? "Salvar" : "Adicionar"}</button></td></tr>`;
}

document.addEventListener("keydown", e => {
  if (e.key === "Escape") $$(".overlay").pop()?.querySelector("[data-close]")?.click();
});
// clicar no rótulo de um campo foca o campo (os rótulos ficam acima, fora do input)
document.addEventListener("click", e => {
  const lbl = e.target.closest(".field > label:not(.check)");
  if (lbl) lbl.parentElement.querySelector("input,select,textarea")?.focus();
});

boot();
