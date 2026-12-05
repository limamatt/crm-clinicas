"use strict";
/* Protótipo: a "API" roda no próprio navegador, com dados fictícios.
   Mesmas regras do servidor (app/main.py): etapas do funil, conflito de agenda, retornos automáticos, painel. */
const MOCK = (() => {
  const KEY = "crm-clinicas-prototipo-v2";
  const STAGES = [["novo", "Novo lead"], ["contato", "Em contato"], ["agendado", "Avaliação agendada"],
    ["avaliado", "Compareceu"], ["fechado", "Paciente (fechou)"], ["perdido", "Perdido"]];
  const STAGE_LABEL = Object.fromEntries(STAGES);
  const DEFAULT_SETTINGS = {
    timezone: "America/Sao_Paulo", inactive_days: 180, posprocedure_days: 2,
    sources: ["Instagram", "Facebook/Instagram Ads", "Google", "Indicação", "WhatsApp", "Site", "Passante"],
    lost_reasons: ["Preço", "Não respondeu", "Escolheu outra clínica", "Só pesquisando", "Contraindicação", "Outro"],
    templates: {
      confirmacao: "Olá, {nome}! Aqui é da {clinica}. Confirmando seu horário de {procedimento} em {data} às {hora} com {profissional}. Podemos confirmar?",
      retorno: "Olá, {nome}! Tudo bem? Já está chegando a hora do seu retorno de {procedimento}. Quer que eu veja um horário para você?",
      pos_procedimento: "Olá, {nome}! Passando para saber como você está depois da sessão de {procedimento}. Qualquer dúvida, estamos à disposição.",
      aniversario: "Feliz aniversário, {nome}! A equipe da {clinica} deseja um dia maravilhoso.",
      reativacao: "Olá, {nome}! Sentimos sua falta aqui na {clinica}. Que tal agendar uma avaliação para cuidar de você?",
      lead: "Olá, {nome}! Aqui é da {clinica}. Vi seu interesse em {procedimento}. Posso te ajudar a agendar uma avaliação?",
    },
  };
  const STARTER = [["Avaliação", 30, 0, 0], ["Toxina botulínica", 45, 1200, 120], ["Preenchimento labial", 60, 1500, 270],
    ["Bioestimulador de colágeno", 60, 2500, 90], ["Limpeza de pele", 60, 250, 30], ["Peeling químico", 45, 400, 30]];
  const FIELDS = ["name", "phone", "email", "birth_date", "cpf", "gender", "address", "source", "campaign", "interest", "notes"];

  let D;  // banco em memória

  // ---------------------------------------------------------------- datas
  const p2 = n => String(n).padStart(2, "0");
  const dOnly = d => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
  const today = () => dOnly(new Date());
  const nowLocalMin = () => { const d = new Date(); return `${dOnly(d)}T${p2(d.getHours())}:${p2(d.getMinutes())}`; };
  let CLOCK = null;  // usado só ao montar a demonstração, para datar os eventos no passado
  const nowUtc = (shiftDays = 0) => new Date((CLOCK ?? Date.now()) + shiftDays * 86400000).toISOString().slice(0, 19);
  const addDays = (iso, n) => { const d = new Date(iso.slice(0, 10) + "T12:00"); d.setDate(d.getDate() + n); return dOnly(d); };
  const addMin = (iso, n) => { const d = new Date(iso); d.setMinutes(d.getMinutes() + n); return `${dOnly(d)}T${p2(d.getHours())}:${p2(d.getMinutes())}`; };
  const br = d => `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`;
  const digits = s => String(s || "").replace(/\D/g, "");

  // ---------------------------------------------------------------- base
  function fail(status, detail) { throw { status, detail }; }
  const nextId = () => ++D.seq;
  const get = (table, id, label) => {
    if (id === null || id === undefined || id === "") return null;
    const r = D[table].find(x => x.id === +id);
    if (!r) fail(404, `${label} não encontrado(a)`);
    return r;
  };
  function save() {
    try { localStorage.setItem(KEY, JSON.stringify(D)); }
    catch {
      // armazenamento cheio (fotos) ou indisponível: tenta sem fotos, senão segue só em memória
      try { localStorage.setItem(KEY, JSON.stringify({ ...D, photos: [] })); } catch { }
    }
  }
  function settings() {
    const s = JSON.parse(JSON.stringify(DEFAULT_SETTINGS));
    const st = D.clinic.settings || {};
    Object.assign(s, st, { templates: { ...s.templates, ...(st.templates || {}) } });
    s.clinic_name = D.clinic.name;
    return s;
  }
  function log(pid, kind, text, user = true) {
    D.activities.push({ id: nextId(), patient_id: pid, user_id: user ? D.me : null, kind, text, created_at: nowUtc() });
  }
  function setStage(p, stage, reason = null) {
    if (p.stage === stage) return;
    let text = `Etapa: ${STAGE_LABEL[p.stage]} → ${STAGE_LABEL[stage]}`;
    if (stage === "perdido" && reason) text += ` (motivo: ${reason})`;
    p.stage = stage; p.lost_reason = stage === "perdido" ? reason : null;
    p.stage_changed_at = p.updated_at = nowUtc();
    log(p.id, "etapa", text);
  }
  const userName = id => D.users.find(u => u.id === id)?.name || null;
  const procName = id => D.procedures.find(p => p.id === id)?.name || null;
  const pro = id => D.professionals.find(p => p.id === id);
  function findByPhone(phone, exclude) {
    const d = digits(phone);
    if (d.length < 8) return null;
    return D.patients.find(p => p.id !== exclude && digits(p.phone).endsWith(d.slice(-8))) || null;
  }
  const apptView = a => {
    const p = D.patients.find(x => x.id === a.patient_id), pf = pro(a.professional_id);
    return { ...a, patient_name: p?.name, patient_phone: p?.phone, procedure_name: procName(a.procedure_id),
      professional_name: pf?.name || null, professional_color: pf?.color || null };
  };

  function emptyClinic(name, adminName, email) {
    D = { seq: 0, seededOn: today(), me: null, clinic: { name, settings: {}, api_key: rndKey() },
      users: [], professionals: [], procedures: [], patients: [], appointments: [], treatments: [], followups: [], activities: [], photos: [],
      wa: { connected: false, number: null, connected_at: null }, chats: [] };
    D.me = nextId();
    D.users.push({ id: D.me, name: adminName, email, role: "admin", active: 1, created_at: nowUtc() });
    for (const [n, dur, price, ret] of STARTER) D.procedures.push({ id: nextId(), name: n, duration_min: dur, price, return_days: ret, active: 1 });
    D.professionals.push({ id: nextId(), ...proFields({ name: adminName, color: "#0b7a5c", active: true }) });
  }
  // ficha do médico/profissional
  function proFields(b) {
    return {
      name: (b.name || "").trim(), specialty: b.specialty || "", color: b.color || "#0b7a5c", active: b.active ? 1 : 0,
      council: b.council === undefined ? "CRM" : (b.council || ""), council_number: b.council_number || "", council_uf: b.council_uf || "SP",
      rqe: b.rqe || "", phone: b.phone || "", email: b.email || "", bio: b.bio || "",
      days: Array.isArray(b.days) ? b.days.map(Number) : [1, 2, 3, 4, 5],
      start: b.start || "08:00", end: b.end || "18:00",
      procedure_ids: Array.isArray(b.procedure_ids) ? b.procedure_ids.map(Number) : [],
      commission: +b.commission || 0,
    };
  }
  function rndKey() { return Array.from(crypto.getRandomValues(new Uint8Array(18)), b => b.toString(16).padStart(2, "0")).join(""); }

  // ---------------------------------------------------------------- rotas
  const R = [];
  const on = (method, pattern, fn) => R.push([method, new RegExp("^" + pattern.replace(/:id/g, "(\\d+)") + "$"), fn]);

  on("POST", "/api/auth/login", b => {
    const u = D.users.find(x => x.email === String(b.email || "").trim().toLowerCase() && x.active);
    D.me = (u || D.users.find(x => x.role === "admin")).id;  // protótipo: qualquer senha entra
    D.loggedIn = true; return { ok: true };
  });
  on("POST", "/api/auth/signup", b => {
    emptyClinic(b.clinic_name.trim(), b.name.trim(), b.email.trim().toLowerCase());
    D.loggedIn = true; return { ok: true };
  });
  on("POST", "/api/auth/logout", () => { D.loggedIn = false; return { ok: true }; });

  on("GET", "/api/me", () => {
    if (!D.loggedIn) fail(401, "Faça login");
    const u = D.users.find(x => x.id === D.me);
    const sort = l => [...l].sort((a, b) => b.active - a.active || a.name.localeCompare(b.name));
    return { user: { ...u, clinic_name: D.clinic.name }, settings: settings(), professionals: sort(D.professionals),
      procedures: sort(D.procedures), stages: STAGES.map(([key, label]) => ({ key, label })), today: today(),
      whatsapp: { ...D.wa, unread: D.chats.reduce((s, c) => s + c.unread, 0) } };
  });

  on("PUT", "/api/settings", b => {
    const st = D.clinic.settings;
    for (const k of ["timezone", "inactive_days", "posprocedure_days", "sources", "lost_reasons"]) if (b[k] != null) st[k] = b[k];
    if (b.templates) st.templates = { ...(st.templates || {}), ...Object.fromEntries(Object.entries(b.templates).filter(([k, v]) => k in DEFAULT_SETTINGS.templates && v)) };
    if (b.clinic_name) D.clinic.name = b.clinic_name;
    return { ok: true };
  });
  on("GET", "/api/settings/api-key", () => ({ api_key: D.clinic.api_key }));
  on("POST", "/api/settings/api-key", () => ({ api_key: (D.clinic.api_key = rndKey()) }));

  on("GET", "/api/users", () => D.users.map(u => ({ ...u })));
  on("POST", "/api/users", b => {
    const email = (b.email || "").trim().toLowerCase();
    if (D.users.some(u => u.email === email)) fail(409, "Este e-mail já tem conta");
    if (!b.password || b.password.length < 6) fail(422, "A senha precisa ter ao menos 6 caracteres");
    const id = nextId();
    D.users.push({ id, name: b.name, email, role: b.role, active: 1, created_at: nowUtc() });
    return { id };
  });
  on("PUT", "/api/users/:id", (b, id) => {
    const u = get("users", id, "Usuário");
    if (u.id === D.me && (!b.active || b.role !== "admin")) fail(422, "Você não pode desativar nem rebaixar a própria conta");
    Object.assign(u, { name: b.name, email: (b.email || "").toLowerCase(), role: b.role, active: b.active ? 1 : 0 });
    return { ok: true };
  });

  const upsert = (table, label, mapFn) => {
    on("POST", `/api/${table}`, b => { const id = nextId(); D[table].push({ id, ...mapFn(b) }); return { id }; });
    on("PUT", `/api/${table}/:id`, (b, id) => { Object.assign(get(table, id, label), mapFn(b)); return { ok: true }; });
  };
  upsert("professionals", "Profissional", b => {
    if (!b.name || b.name.trim().length < 2) fail(422, "Informe o nome do profissional");
    return proFields(b);
  });
  // números do mês por profissional (aba Médicos)
  on("GET", "/api/professionals/stats", (_, __, qs) => {
    const month = /^\d{4}-\d{2}$/.test(qs.get("month") || "") ? qs.get("month") : today().slice(0, 7);
    const now = nowLocalMin();
    return D.professionals.map(p => {
      const ap = D.appointments.filter(a => a.professional_id === p.id);
      const inM = ap.filter(a => a.starts_at.startsWith(month) && a.status !== "cancelado");
      const tr = D.treatments.filter(t => t.professional_id === p.id && t.date.startsWith(month));
      const revenue = tr.reduce((s, t) => s + t.value, 0);
      const next = ap.filter(a => a.starts_at >= now && ["agendado", "confirmado"].includes(a.status)).sort((a, b) => a.starts_at.localeCompare(b.starts_at))[0];
      return { id: p.id, appointments: inM.length, attended: inM.filter(a => a.status === "compareceu").length,
        missed: inM.filter(a => a.status === "faltou").length, revenue, commission_value: revenue * (p.commission || 0) / 100,
        patients: new Set(D.treatments.filter(t => t.professional_id === p.id).map(t => t.patient_id)).size,
        next: next ? { starts_at: next.starts_at, patient_name: D.patients.find(x => x.id === next.patient_id)?.name } : null };
    });
  });
  upsert("procedures", "Procedimento", b => ({ name: b.name, duration_min: +b.duration_min, price: +b.price, return_days: +b.return_days, active: b.active ? 1 : 0 }));

  // pacientes
  function listPatients(q = "", stage = "", view = "") {
    const now = nowLocalMin(), ql = q.trim().toLowerCase(), qd = digits(q), cut = nowUtc(-30);
    return D.patients.filter(p => {
      if (ql && !(p.name.toLowerCase().includes(ql) || (p.email || "").toLowerCase().includes(ql) ||
        (qd && (digits(p.phone).includes(qd) || digits(p.cpf).includes(qd))))) return false;
      if (stage && p.stage !== stage) return false;
      if (view === "funnel" && ["fechado", "perdido"].includes(p.stage) && p.stage_changed_at < cut) return false;
      return true;
    }).map(p => {
      const tr = D.treatments.filter(t => t.patient_id === p.id);
      const next = D.appointments.filter(a => a.patient_id === p.id && a.starts_at >= now && ["agendado", "confirmado"].includes(a.status))
        .map(a => a.starts_at).sort()[0] || null;
      return { ...p, last_visit: tr.map(t => t.date).sort().pop() || null, next_appointment: next,
        total_spent: tr.reduce((s, t) => s + t.value, 0) };
    }).sort((a, b) => b.stage_changed_at.localeCompare(a.stage_changed_at));
  }
  on("GET", "/api/patients", (_, __, qs) => listPatients(qs.get("q") || "", qs.get("stage") || "", qs.get("view") || ""));
  function createPatient(b) {
    if (!b.name || b.name.trim().length < 2) fail(422, "Confira os campos: name");
    const dup = findByPhone(b.phone);
    if (dup) fail(409, `Já existe cadastro com este telefone: ${dup.name} (#${dup.id})`);
    const now = nowUtc(), id = nextId(), stage = STAGE_LABEL[b.stage] ? b.stage : "novo";
    const p = { id, stage, lost_reason: null, anamnese: b.anamnese || {}, consent_lgpd: b.consent_lgpd ? 1 : 0,
      created_at: now, updated_at: now, stage_changed_at: now };
    FIELDS.forEach(k => p[k] = (typeof b[k] === "string" ? b[k].trim() : b[k]) || null);
    D.patients.push(p);
    log(id, "cadastro", `Cadastrado como ${STAGE_LABEL[stage]}` + (p.source ? ` (origem: ${p.source})` : ""));
    return { id };
  }
  on("POST", "/api/patients", createPatient);
  on("GET", "/api/patients/:id", (_, id) => {
    const p = get("patients", id, "Paciente"), pid = p.id;
    const tview = t => ({ ...t, procedure_name: procName(t.procedure_id), professional_name: pro(t.professional_id)?.name || null });
    return {
      ...p, anamnese: { ...p.anamnese },
      appointments: D.appointments.filter(a => a.patient_id === pid).map(apptView).sort((a, b) => b.starts_at.localeCompare(a.starts_at)),
      treatments: D.treatments.filter(t => t.patient_id === pid).map(tview).sort((a, b) => b.date.localeCompare(a.date) || b.id - a.id),
      followups: D.followups.filter(f => f.patient_id === pid).map(f => ({ ...f, procedure_name: procName(D.treatments.find(t => t.id === f.treatment_id)?.procedure_id) }))
        .sort((a, b) => (b.status === "pendente") - (a.status === "pendente") || a.due_date.localeCompare(b.due_date)),
      activities: D.activities.filter(a => a.patient_id === pid).map(a => ({ ...a, user_name: userName(a.user_id) }))
        .sort((a, b) => b.created_at.localeCompare(a.created_at) || b.id - a.id),
      photos: D.photos.filter(f => f.patient_id === pid).map(({ data, ...f }) => f).sort((a, b) => b.taken_at.localeCompare(a.taken_at) || b.id - a.id),
    };
  });
  on("PUT", "/api/patients/:id", (b, id) => {
    const p = get("patients", id, "Paciente");
    const dup = findByPhone(b.phone, p.id);
    if (dup) fail(409, `Já existe cadastro com este telefone: ${dup.name} (#${dup.id})`);
    FIELDS.forEach(k => p[k] = (typeof b[k] === "string" ? b[k].trim() : b[k]) || null);
    if (b.anamnese) p.anamnese = b.anamnese;
    if (b.consent_lgpd != null) { if (b.consent_lgpd && !p.consent_lgpd) log(p.id, "lgpd", "Consentimento LGPD registrado"); p.consent_lgpd = b.consent_lgpd ? 1 : 0; }
    p.updated_at = nowUtc();
    return { ok: true };
  });
  on("DELETE", "/api/patients/:id", (_, id) => {
    const pid = get("patients", id, "Paciente").id;
    for (const t of ["photos", "activities", "followups", "treatments", "appointments"]) D[t] = D[t].filter(x => x.patient_id !== pid);
    D.patients = D.patients.filter(p => p.id !== pid);
    return { ok: true };
  });
  on("POST", "/api/patients/:id/stage", (b, id) => {
    if (!STAGE_LABEL[b.stage]) fail(422, "Etapa inválida");
    setStage(get("patients", id, "Paciente"), b.stage, b.lost_reason);
    return { ok: true };
  });
  on("POST", "/api/patients/:id/notes", (b, id) => {
    const p = get("patients", id, "Paciente");
    log(p.id, b.kind, b.text);
    if (["whatsapp", "ligacao"].includes(b.kind) && p.stage === "novo") setStage(p, "contato");
    return { ok: true };
  });

  // fotos (ficam reduzidas, como JPEG, dentro do navegador)
  on("POST", "/api/patients/:id/photos", async (fd, id) => {
    const p = get("patients", id, "Paciente");
    const file = fd.get("file");
    if (!file || !/^image\/(jpeg|png|webp|gif)$/.test(file.type)) fail(422, "Envie uma imagem JPG, PNG ou WEBP");
    const data = await shrink(file);
    const label = ["antes", "depois", "outro"].includes(fd.get("label")) ? fd.get("label") : "outro";
    const pid = nextId();
    D.photos.push({ id: pid, patient_id: p.id, label, caption: (fd.get("caption") || "").trim() || null, taken_at: fd.get("taken_at") || today(), data });
    log(p.id, "foto", `Foto adicionada (${label})`);
    return { id: pid };
  });
  on("DELETE", "/api/photos/:id", (_, id) => {
    const f = get("photos", id, "Foto");
    D.photos = D.photos.filter(x => x.id !== f.id);
    log(f.patient_id, "foto", `Foto removida (${f.label})`);
    return { ok: true };
  });
  function shrink(file) {
    return new Promise((ok, bad) => {
      const img = new Image();
      img.onload = () => {
        const k = Math.min(1, 900 / Math.max(img.width, img.height));
        const c = document.createElement("canvas");
        c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
        c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
        URL.revokeObjectURL(img.src);
        ok(c.toDataURL("image/jpeg", 0.82));
      };
      img.onerror = () => bad({ status: 422, detail: "Não foi possível ler a imagem" });
      img.src = URL.createObjectURL(file);
    });
  }

  // agenda
  function checkConflict(proId, start, end, exclude = 0) {
    if (!proId) return;
    const c = D.appointments.find(a => a.professional_id === proId && a.id !== exclude && a.status !== "cancelado" && a.starts_at < end && a.ends_at > start);
    if (c) fail(409, `Conflito: o profissional já atende ${D.patients.find(p => p.id === c.patient_id)?.name} às ${c.starts_at.slice(11, 16)}`);
  }
  function times(b, proc) {
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(b.starts_at || "")) fail(422, "Data/hora inválida");
    const end = addMin(b.starts_at, b.duration_min || proc?.duration_min || 60);
    const price = b.price != null ? b.price : (proc && b.kind !== "avaliacao" ? proc.price : 0);
    return [b.starts_at, end, price];
  }
  on("GET", "/api/appointments", (_, __, qs) => {
    const s = qs.get("start"), e = qs.get("end"), pf = +qs.get("professional_id") || 0;
    return D.appointments.filter(a => a.starts_at >= s && a.starts_at < e && (!pf || a.professional_id === pf))
      .map(apptView).sort((a, b) => a.starts_at.localeCompare(b.starts_at));
  });
  function createAppt(b) {
    const p = get("patients", b.patient_id, "Paciente");
    get("professionals", b.professional_id, "Profissional");
    const proc = get("procedures", b.procedure_id, "Procedimento");
    const [start, end, price] = times(b, proc);
    checkConflict(b.professional_id, start, end);
    const id = nextId();
    D.appointments.push({ id, patient_id: p.id, professional_id: b.professional_id || null, procedure_id: b.procedure_id || null,
      kind: b.kind || "procedimento", starts_at: start, ends_at: end, status: "agendado", price, notes: b.notes || null, created_at: nowUtc() });
    log(p.id, "agenda", `Agendado: ${proc ? proc.name : b.kind} em ${br(start)} às ${start.slice(11, 16)}`);
    if (["novo", "contato"].includes(p.stage)) setStage(p, "agendado");
    return { id };
  }
  on("POST", "/api/appointments", createAppt);
  on("PUT", "/api/appointments/:id", (b, id) => {
    const a = get("appointments", id, "Agendamento");
    get("professionals", b.professional_id, "Profissional");
    const proc = get("procedures", b.procedure_id, "Procedimento");
    const [start, end, price] = times(b, proc);
    checkConflict(b.professional_id, start, end, a.id);
    if (start !== a.starts_at) log(a.patient_id, "agenda", `Reagendado de ${br(a.starts_at)} ${a.starts_at.slice(11, 16)} para ${br(start)} ${start.slice(11, 16)}`);
    Object.assign(a, { professional_id: b.professional_id || null, procedure_id: b.procedure_id || null, kind: b.kind, starts_at: start, ends_at: end, price, notes: b.notes || null });
    return { ok: true };
  });
  const ST_LABEL = { agendado: "Agendado", confirmado: "Confirmado", compareceu: "Compareceu", faltou: "Faltou", cancelado: "Cancelado" };
  function apptStatus(b, id) {
    const a = get("appointments", id, "Agendamento");
    if (!ST_LABEL[b.status]) fail(422, "Status inválido");
    if (a.status === b.status) return { ok: true };
    const p = get("patients", a.patient_id, "Paciente"), proc = D.procedures.find(x => x.id === a.procedure_id);
    log(p.id, "agenda", `${ST_LABEL[b.status]}: ${proc ? proc.name : a.kind} de ${br(a.starts_at)} às ${a.starts_at.slice(11, 16)}`);
    if (a.status === "compareceu") {
      for (const t of D.treatments.filter(t => t.appointment_id === a.id)) {
        D.followups = D.followups.filter(f => !(f.treatment_id === t.id && f.status === "pendente"));
        D.treatments = D.treatments.filter(x => x.id !== t.id);
      }
    }
    a.status = b.status;
    if (b.status === "compareceu") {
      const day = a.starts_at.slice(0, 10);
      if (a.kind === "avaliacao" || !proc) { if (["novo", "contato", "agendado"].includes(p.stage)) setStage(p, "avaliado"); }
      else {
        const tid = nextId();
        D.treatments.push({ id: tid, patient_id: p.id, procedure_id: proc.id, professional_id: a.professional_id, appointment_id: a.id, date: day, value: a.price, notes: null, created_at: nowUtc() });
        followupsFor(p.id, tid, proc, day);
        if (p.stage !== "fechado") setStage(p, "fechado");
      }
    }
    return { ok: true };
  }
  on("POST", "/api/appointments/:id/status", apptStatus);
  function followupsFor(pid, tid, proc, day) {
    const s = settings();
    if (proc.return_days) D.followups.push({ id: nextId(), patient_id: pid, kind: "retorno", due_date: addDays(day, proc.return_days), status: "pendente", note: null, treatment_id: tid, created_at: nowUtc(), done_at: null });
    if (+s.posprocedure_days > 0) D.followups.push({ id: nextId(), patient_id: pid, kind: "pos_procedimento", due_date: addDays(day, +s.posprocedure_days), status: "pendente", note: null, treatment_id: tid, created_at: nowUtc(), done_at: null });
  }

  on("POST", "/api/treatments", b => {
    const p = get("patients", b.patient_id, "Paciente"), proc = get("procedures", b.procedure_id, "Procedimento");
    const id = nextId();
    D.treatments.push({ id, patient_id: p.id, procedure_id: proc.id, professional_id: b.professional_id || null, appointment_id: null,
      date: b.date, value: b.value != null ? b.value : proc.price, notes: b.notes || null, created_at: nowUtc() });
    followupsFor(p.id, id, proc, b.date);
    log(p.id, "procedimento", `Procedimento registrado: ${proc.name} em ${br(b.date)}`);
    if (p.stage !== "fechado") setStage(p, "fechado");
    return { id };
  });
  on("DELETE", "/api/treatments/:id", (_, id) => {
    const t = get("treatments", id, "Procedimento");
    D.followups = D.followups.filter(f => !(f.treatment_id === t.id && f.status === "pendente"));
    D.treatments = D.treatments.filter(x => x.id !== t.id);
    log(t.patient_id, "procedimento", `Registro de procedimento removido (${br(t.date)})`);
    return { ok: true };
  });

  // retornos
  const FU = { retorno: "Retorno", pos_procedimento: "Pós-procedimento", reativacao: "Reativação", personalizado: "Lembrete" };
  on("POST", "/api/followups", b => {
    get("patients", b.patient_id, "Paciente");
    const id = nextId();
    D.followups.push({ id, patient_id: +b.patient_id, kind: b.kind, due_date: b.due_date, status: "pendente", note: b.note || null, treatment_id: null, created_at: nowUtc(), done_at: null });
    return { id };
  });
  on("POST", "/api/followups/:id/status", (b, id) => {
    const f = get("followups", id, "Lembrete"), due = b.due_date || f.due_date;
    if (b.status === "feito") log(f.patient_id, "retorno", `${FU[f.kind]}: contato feito`);
    else if (b.due_date && due !== f.due_date) log(f.patient_id, "retorno", `${FU[f.kind]} adiado para ${br(due)}`);
    Object.assign(f, { status: b.status, due_date: due, done_at: b.status !== "pendente" ? nowUtc() : null });
    return { ok: true };
  });
  on("GET", "/api/followups/overview", () => {
    const t = today(), tm = addDays(t, 1), s = settings(), pat = id => D.patients.find(p => p.id === id);
    const confirm = D.appointments.filter(a => a.status === "agendado" && a.starts_at.startsWith(tm)).map(apptView).sort((a, b) => a.starts_at.localeCompare(b.starts_at));
    const followups = D.followups.filter(f => f.status === "pendente" && f.due_date <= addDays(t, 7)).map(f => ({
      ...f, patient_name: pat(f.patient_id)?.name, patient_phone: pat(f.patient_id)?.phone,
      procedure_name: procName(D.treatments.find(x => x.id === f.treatment_id)?.procedure_id),
    })).sort((a, b) => a.due_date.localeCompare(b.due_date));
    const yearStart = `${t.slice(0, 4)}-01-01`, tDate = new Date(t + "T12:00");
    const birthdays = [];
    for (const p of D.patients) {
      if (!p.birth_date || p.stage === "perdido") continue;
      let next = new Date(`${t.slice(0, 4)}${p.birth_date.slice(4)}T12:00`);
      if (next < new Date(tDate.getTime() - 86400000 * 1.5)) next.setFullYear(next.getFullYear() + 1);
      const days = Math.round((next - tDate) / 86400000);
      if (days <= 7) birthdays.push({ id: p.id, name: p.name, phone: p.phone, birth_date: p.birth_date, days,
        age: next.getFullYear() - +p.birth_date.slice(0, 4),
        sent: D.activities.filter(a => a.patient_id === p.id && a.kind === "aniversario" && a.created_at >= yearStart).length });
    }
    birthdays.sort((a, b) => a.days - b.days);
    const cutoff = addDays(t, -(+s.inactive_days || 180)), recent = nowUtc(-30);
    const inactive = [];
    for (const p of D.patients) {
      const tr = D.treatments.filter(x => x.patient_id === p.id).sort((a, b) => b.date.localeCompare(a.date));
      if (!tr.length || tr[0].date >= cutoff) continue;
      if (D.appointments.some(a => a.patient_id === p.id && a.starts_at >= t && ["agendado", "confirmado"].includes(a.status))) continue;
      if (D.activities.some(a => a.patient_id === p.id && a.kind === "reativacao" && a.created_at >= recent)) continue;
      inactive.push({ id: p.id, name: p.name, phone: p.phone, last_visit: tr[0].date, procedure_name: procName(tr[0].procedure_id) });
    }
    inactive.sort((a, b) => b.last_visit.localeCompare(a.last_visit));
    return { today: t, confirm, followups, birthdays, inactive: inactive.slice(0, 50) };
  });

  // painel
  on("GET", "/api/dashboard", (_, __, qs) => {
    const t = today();
    let month = qs.get("month");
    if (!/^\d{4}-\d{2}$/.test(month || "")) month = t.slice(0, 7);
    const [y, m] = month.split("-").map(Number);
    const a = `${month}-01`, b = m === 12 ? `${y + 1}-01-01` : `${y}-${p2(m + 1)}-01`;
    const inM = v => v >= a && v < b;
    const leads = D.patients.filter(p => inM(p.created_at));
    const appts = D.appointments.filter(x => inM(x.starts_at));
    const treat = D.treatments.filter(x => inM(x.date)).map(x => ({ ...x, procedure_name: procName(x.procedure_id), source: D.patients.find(p => p.id === x.patient_id)?.source }));
    const attended = appts.filter(x => x.status === "compareceu").length, missed = appts.filter(x => x.status === "faltou").length;
    const revenue = treat.reduce((s, x) => s + x.value, 0), closed = leads.filter(p => p.stage === "fechado").length;
    const bySrc = {}, byProc = {}, lost = {};
    const src = k => bySrc[k] ??= { source: k, leads: 0, closed: 0, revenue: 0 };
    leads.forEach(p => { const d = src(p.source || "Não informado"); d.leads++; d.closed += p.stage === "fechado"; });
    treat.forEach(x => { src(x.source || "Não informado").revenue += x.value; const d = byProc[x.procedure_name || "Outro"] ??= { procedure: x.procedure_name || "Outro", count: 0, revenue: 0 }; d.count++; d.revenue += x.value; });
    D.patients.filter(p => p.stage === "perdido" && inM(p.stage_changed_at)).forEach(p => { const k = p.lost_reason || "Sem motivo"; lost[k] = (lost[k] || 0) + 1; });
    const round1 = v => Math.round(v * 10) / 10;
    return {
      month,
      kpis: {
        new_leads: leads.length, closed_from_leads: closed, conversion: leads.length ? round1(closed / leads.length * 100) : 0,
        appointments: appts.filter(x => x.status !== "cancelado").length,
        evaluations: appts.filter(x => x.kind === "avaliacao" && x.status !== "cancelado").length,
        attended, missed, no_show_rate: attended + missed ? round1(missed / (attended + missed) * 100) : 0,
        revenue, procedures_done: treat.length,
        avg_ticket: treat.length ? Math.round(revenue / new Set(treat.map(x => x.patient_id)).size * 100) / 100 : 0,
        pending_followups: D.followups.filter(f => f.status === "pendente" && f.due_date <= t).length,
      },
      funnel: STAGES.map(([key, label]) => ({ key, label, count: D.patients.filter(p => p.stage === key).length })),
      by_source: Object.values(bySrc).sort((x, y) => y.revenue - x.revenue || y.leads - x.leads),
      by_procedure: Object.values(byProc).sort((x, y) => y.revenue - x.revenue),
      lost_reasons: Object.entries(lost).map(([reason, n]) => ({ reason, n })).sort((x, y) => y.n - x.n),
      today: D.appointments.filter(x => x.starts_at.startsWith(t) && x.status !== "cancelado").map(x => ({ ...apptView(x), patient_id: x.patient_id }))
        .sort((x, y) => x.starts_at.localeCompare(y.starts_at)),
    };
  });

  // ---------------------------------------------------------------- WhatsApp (simulado)
  const waOn = () => { if (!D.wa.connected) fail(409, "Conecte o WhatsApp primeiro"); };
  const chatPatient = c => c.patient_id ? D.patients.find(p => p.id === c.patient_id) : null;
  function chatView(c, full = false) {
    const p = chatPatient(c), last = c.messages[c.messages.length - 1];
    const v = { id: c.id, phone: c.phone, name: p?.name || c.name, unread: c.unread, patient_id: p?.id || null,
      stage: p?.stage || null, last_text: last?.text || "", last_dir: last?.dir, last_at: last?.at || c.created_at };
    if (full) {
      v.messages = c.messages.map(m => ({ ...m }));
      if (p) {
        const n = D.appointments.filter(a => a.patient_id === p.id && a.starts_at >= nowLocalMin() && ["agendado", "confirmado"].includes(a.status))
          .sort((a, b) => a.starts_at.localeCompare(b.starts_at))[0];
        if (n) { const a = apptView(n); v.next = { id: a.id, starts_at: a.starts_at, status: a.status, kind: a.kind, procedure_name: a.procedure_name, professional_name: a.professional_name }; }
        const lt = D.treatments.filter(t => t.patient_id === p.id).sort((a, b) => b.date.localeCompare(a.date))[0];
        v.interest = p.interest || (lt ? procName(lt.procedure_id) : null);
      }
    }
    return v;
  }
  function newChat(phone, name, patientId) {
    const c = { id: nextId(), phone, name, patient_id: patientId || null, unread: 0, messages: [], created_at: nowUtc() };
    D.chats.push(c);
    return c;
  }
  function pushMsg(c, dir, text, by = null) {
    const m = { id: nextId(), dir, text, at: nowUtc(), by, status: dir === "out" ? "entregue" : null };
    c.messages.push(m);
    if (dir === "in") c.unread++;
    return m;
  }
  on("GET", "/api/whatsapp", () => ({ ...D.wa }));
  on("POST", "/api/whatsapp/connect", b => {
    if (digits(b.number).length < 10) fail(422, "Informe o número de WhatsApp da clínica com DDD");
    D.wa = { connected: true, number: b.number, connected_at: nowUtc() };
    return { ok: true };
  });
  on("POST", "/api/whatsapp/disconnect", () => { D.wa = { connected: false, number: null, connected_at: null }; return { ok: true }; });
  on("GET", "/api/whatsapp/chats", (_, __, qs) => {
    waOn();
    const q = (qs.get("q") || "").toLowerCase(), qd = digits(q), f = qs.get("filter") || "";
    return D.chats.map(c => chatView(c)).filter(c =>
      (!q || c.name.toLowerCase().includes(q) || (qd && digits(c.phone).includes(qd))) &&
      (f !== "unread" || c.unread) && (f !== "leads" || !c.patient_id || ["novo", "contato"].includes(c.stage)))
      .sort((a, b) => b.last_at.localeCompare(a.last_at));
  });
  on("GET", "/api/whatsapp/chats/:id", (_, id) => {
    waOn();
    const c = get("chats", id, "Conversa");
    c.unread = 0;
    return chatView(c, true);
  });
  on("POST", "/api/whatsapp/open", b => {
    waOn();
    const d = digits(b.phone);
    if (d.length < 8) fail(422, "Telefone inválido");
    let c = D.chats.find(x => digits(x.phone).endsWith(d.slice(-8)));
    if (!c) { const p = findByPhone(b.phone); c = newChat(b.phone, p?.name || b.name || b.phone, p?.id); }
    return { id: c.id };
  });
  on("POST", "/api/whatsapp/chats/:id/messages", (b, id) => {
    waOn();
    const c = get("chats", id, "Conversa"), text = String(b.text || "").trim();
    if (!text) fail(422, "Escreva a mensagem");
    const m = pushMsg(c, "out", text, userName(D.me));
    const p = chatPatient(c);
    if (p) {
      log(p.id, "whatsapp", `WhatsApp enviado: ${text.length > 160 ? text.slice(0, 160) + "…" : text}`);
      if (p.stage === "novo") setStage(p, "contato");
    }
    return m;
  });
  on("POST", "/api/whatsapp/chats/:id/lead", (b, id) => {
    const c = get("chats", id, "Conversa");
    if (c.patient_id) return { id: c.patient_id };
    const first = c.messages.find(m => m.dir === "in");
    const r = createPatient({ name: b.name || c.name, phone: c.phone, source: "WhatsApp", stage: "novo", interest: b.interest || null,
      notes: first ? `Primeira mensagem: "${first.text}"` : null });
    c.patient_id = r.id;
    return r;
  });
  // ferramentas do apresentador: resposta do paciente e novo contato chegando
  const REPLIES = [
    [/confirm/i, "Confirmo sim! Obrigada pelo lembrete."], [/retorno|horário/i, "Quero sim. Pode ser quinta à tarde?"],
    [/anivers/i, "Que amor, muito obrigada!! ❤️"], [/como você está|depois da sessão/i, "Estou ótima, já estou vendo diferença. Obrigada!"],
    [/avalia/i, "Pode ser! Quais horários vocês têm essa semana?"], [/valor|R\$|preço/i, "Entendi. Dá para parcelar no cartão?"],
  ];
  on("POST", "/api/whatsapp/chats/:id/reply", (_, id) => {
    const c = get("chats", id, "Conversa");
    const lastOut = [...c.messages].reverse().find(m => m.dir === "out");
    if (!lastOut || c.messages[c.messages.length - 1].dir === "in") return null;
    const hit = REPLIES.find(([re]) => re.test(lastOut.text));
    lastOut.status = "lida";
    return pushMsg(c, "in", hit ? hit[1] : "Perfeito, obrigada!");
  });
  const INCOMING = [
    ["Fernanda Castro", "Oi! Vi o anúncio da toxina botulínica. Quanto fica a aplicação na testa?", "Facebook/Instagram Ads", "Botox Dezembro", "Toxina botulínica"],
    ["Rafaela Nunes", "Boa tarde! Vocês fazem preenchimento labial? Queria marcar uma avaliação.", "Facebook/Instagram Ads", "Lábios Verão", "Preenchimento labial"],
    ["Carolina Mendes", "Olá, uma amiga me indicou. Gostaria de saber sobre limpeza de pele.", "Indicação", null, "Limpeza de pele"],
    ["Juliana Prado", "Oi, vocês têm horário para bioestimulador ainda este mês?", "Google", null, "Bioestimulador de colágeno"],
  ];
  on("POST", "/api/whatsapp/simulate-incoming", () => {
    waOn();
    D.waIncoming = (D.waIncoming || 0) + 1;
    const [name, text, source, campaign, interest] = INCOMING[(D.waIncoming - 1) % INCOMING.length];
    const phone = `(11) 9${8000 + Math.floor(Math.random() * 1999)}-${1000 + Math.floor(Math.random() * 8999)}`;
    const uname = D.waIncoming > INCOMING.length ? `${name} ${D.waIncoming}` : name;
    const r = createPatient({ name: uname, phone, source, campaign, interest, stage: "novo" });
    log(r.id, "whatsapp", `Mensagem recebida pelo WhatsApp${campaign ? ` (anúncio: ${campaign})` : ""}: "${text}"`, false);
    const c = newChat(phone, uname, r.id);
    pushMsg(c, "in", text);
    return { id: c.id, name: uname };
  });

  // ---------------------------------------------------------------- dados de demonstração
  function seed() {
    let s = 20261205;
    const rnd = () => { s |= 0; s = s + 0x6D2B79F5 | 0; let t = Math.imul(s ^ s >>> 15, 1 | s); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
    const int = (a, b) => a + Math.floor(rnd() * (b - a + 1));
    const pick = l => l[Math.floor(rnd() * l.length)];
    emptyClinic("Clínica Bella Pele", "Dra. Camila Rocha", "camila@bellapele.com.br");
    D.loggedIn = false;
    const procIds = names => D.procedures.filter(p => names.includes(p.name)).map(p => p.id);
    const [cam] = D.professionals;
    Object.assign(cam, proFields({ name: "Dra. Camila Rocha", specialty: "Dermatologista", color: "#0b7a5c", active: true,
      council: "CRM", council_number: "145872", council_uf: "SP", rqe: "58214", phone: "(11) 98877-2210", email: "camila@bellapele.com.br",
      bio: "Dermatologista com foco em rejuvenescimento facial e tratamento de manchas. Membro da Sociedade Brasileira de Dermatologia.",
      days: [1, 2, 3, 4, 5], start: "08:00", end: "18:00", commission: 40,
      procedure_ids: procIds(["Avaliação", "Toxina botulínica", "Bioestimulador de colágeno", "Peeling químico"]) }));
    const raf = { id: nextId(), ...proFields({ name: "Dr. Rafael Lima", specialty: "Cirurgião plástico", color: "#c2255c", active: true,
      council: "CRM", council_number: "98341", council_uf: "SP", rqe: "31077", phone: "(11) 97654-3321", email: "rafael@bellapele.com.br",
      bio: "Cirurgião plástico, atende harmonização facial e preenchimentos. Na clínica às terças, quintas e sábados.",
      days: [2, 4, 6], start: "09:00", end: "19:00", commission: 50,
      procedure_ids: procIds(["Avaliação", "Preenchimento labial", "Toxina botulínica", "Bioestimulador de colágeno"]) }) };
    const jul = { id: nextId(), ...proFields({ name: "Juliana Alves", specialty: "Esteticista", color: "#b7791f", active: true,
      council: "", phone: "(11) 96543-1188", email: "juliana@bellapele.com.br",
      bio: "Esteticista responsável por limpeza de pele, peelings e protocolos de pós-procedimento.",
      days: [1, 2, 3, 4, 5, 6], start: "08:00", end: "17:00", commission: 30,
      procedure_ids: procIds(["Limpeza de pele", "Peeling químico"]) }) };
    D.professionals.push(raf, jul);
    D.users.push({ id: nextId(), name: "Larissa (recepção)", email: "recepcao@bellapele.com.br", role: "recepcao", active: 1, created_at: nowUtc() });
    const procs = Object.fromEntries(D.procedures.map(p => [p.name, p]));
    const who = { "Toxina botulínica": [cam, raf], "Preenchimento labial": [raf], "Bioestimulador de colágeno": [cam, raf], "Limpeza de pele": [jul], "Peeling químico": [jul], "Avaliação": [cam, cam, raf] };
    const T = ["Toxina botulínica", "Preenchimento labial", "Bioestimulador de colágeno", "Limpeza de pele", "Peeling químico"];
    const SRC = ["Instagram", "Facebook/Instagram Ads", "Google", "Indicação", "WhatsApp", "Site"];
    const FIRST = ["Ana", "Beatriz", "Camila", "Daniela", "Eduarda", "Fernanda", "Gabriela", "Helena", "Isabela", "Juliana", "Larissa", "Mariana", "Natália", "Patrícia", "Renata", "Sabrina", "Tatiana", "Vanessa", "Carla", "Luana", "Marcos", "Rodrigo", "Paula", "Aline", "Bruna", "Cristina", "Débora", "Elaine", "Flávia", "Priscila", "Lucas", "Simone", "Viviane", "Raquel", "Letícia", "Joana"];
    const LAST = ["Silva", "Souza", "Oliveira", "Santos", "Lima", "Pereira", "Costa", "Almeida", "Ferreira", "Rodrigues", "Martins", "Barbosa", "Ribeiro", "Carvalho", "Gomes", "Araújo"];
    const used = new Set();
    const name = () => { let n; do n = `${pick(FIRST)} ${pick(LAST)}`; while (used.has(n)); used.add(n); return n; };
    const t = today(), busy = new Set();
    const slot = (day, pid) => {
      const pf = D.professionals.find(x => x.id === pid);
      const hours = [8, 9, 10, 11, 13, 14, 15, 16, 17, 18].filter(h => h >= +pf.start.slice(0, 2) && h < +pf.end.slice(0, 2));
      for (let i = 0; i < 60; i++) {
        const h = pick(hours), m = pick([0, 30]), k = `${day}|${pid}|${h}`;
        if (!busy.has(k)) { busy.add(k); return `${day}T${p2(h)}:${p2(m)}`; }
      }
      return null;
    };
    // relógio simulado: cada cadastro, agendamento e presença fica registrado na data em que "aconteceu"
    const DAY = 86400000, born = {};
    const at = ms => { CLOCK = Math.min(ms, Date.now()); };
    const book = (pid, pn, dayOff, status, kind = "procedimento") => {
      const pro = pick(who[pn]);
      let d = day(dayOff);
      for (let i = 0; i < 7 && !pro.days.includes(new Date(d + "T12:00").getDay()); i++) d = addDays(d, dayOff >= 0 ? 1 : -1);  // só nos dias em que o profissional atende
      const st = slot(d, pro.id);
      if (!st) return;
      const when = new Date(st).getTime();
      try {
        at(Math.max(born[pid] + 3600000, when - int(2, 9) * DAY));
        const { id } = createAppt({ patient_id: pid, professional_id: pro.id, procedure_id: procs[pn].id, kind, starts_at: st });
        if (status) { at(when + (status === "confirmado" ? -DAY : 50 * 60000)); apptStatus({ status }, id); }
      } catch { }
    };
    const patient = (stage, createdAgo, extra = {}) => {
      const ms = Date.now() - createdAgo * DAY - int(1, 8) * 3600000;
      at(ms);
      const id = createPatient({
        name: name(), phone: `(11) 9${int(1000, 9999)}-${int(1000, 9999)}`, source: pick(SRC), stage, consent_lgpd: true,
        birth_date: `${int(1972, 2003)}-${p2(int(1, 12))}-${p2(int(1, 28))}`, ...extra }).id;
      born[id] = CLOCK;
      return id;
    };
    const day = n => addDays(t, n);
    const monthDay = +t.slice(8, 10);
    const recent = () => rnd() < .55 ? int(0, monthDay - 1) : int(monthDay, 45);  // boa parte no mês atual, para o painel ter números

    for (let i = 0; i < 7; i++) patient("novo", int(0, Math.min(6, monthDay - 1)), { interest: pick(T) });
    for (let i = 0; i < 5; i++) {
      const id = patient("contato", int(1, 12), { interest: pick(T) });
      at(born[id] + int(1, 20) * 3600000);
      log(id, "whatsapp", "Pediu valores pelo WhatsApp; enviei a tabela e expliquei a avaliação.");
    }
    for (let k = 0; k < 6; k++) book(patient("contato", recent(), { interest: pick(T) }), "Avaliação", (k % 5) + (k < 3 ? 0 : 1), k === 2 || k === 4 ? "confirmado" : null, "avaliacao");
    for (let k = 0; k < 4; k++) book(patient("contato", k + 4 + int(1, 10), { interest: pick(T) }), "Avaliação", -(k + 2), "compareceu", "avaliacao");
    for (const r of ["Preço", "Não respondeu", "Escolheu outra clínica", "Só pesquisando", "Preço"]) {
      const id = patient("contato", recent() + 3, { interest: pick(T) });
      at(born[id] + int(2, 6) * DAY);
      setStage(D.patients.find(p => p.id === id), "perdido", r);
    }
    let showcase = null;
    for (let k = 0; k < 14; k++) {
      let pn = pick(T), ago;
      if (k < 4) { pn = "Toxina botulínica"; ago = procs[pn].return_days - int(-3, 5); }
      else if (k < 7) ago = int(200, 420);
      else ago = recent();
      const extraAgo = k >= 7 && rnd() < .6 ? int(0, Math.max(0, monthDay - 1)) : null;
      const first = Math.max(ago, k === 7 ? 95 : 0, extraAgo ?? 0);
      const bd = k < 3 ? `${int(1976, 1998)}${day(k * 2).slice(4)}` : undefined;
      const id = patient("contato", first + (k >= 8 ? int(1, 3) : int(3, 15)), bd ? { birth_date: bd } : {});
      if (k === 7) { book(id, "Bioestimulador de colágeno", -95, "compareceu"); showcase = id; }
      book(id, pn, -ago, "compareceu");
      if (extraAgo !== null) book(id, pick(T), -extraAgo, "compareceu");
      if (k >= 9) book(id, pick(T), int(0, 6), pick([null, "confirmado"]));
    }
    for (const st of ["faltou", "cancelado"]) book(patient("contato", int(4, 20), { interest: "Limpeza de pele" }), "Limpeza de pele", -1, st);

    // ficha de exemplo completa: anamnese, anotação e fotos antes/depois
    const sp = D.patients.find(p => p.id === showcase);
    sp.anamnese = { alergias: "Dipirona", queixa: "Flacidez no rosto e linhas de expressão na testa", anteriores: "Toxina há 2 anos em outra clínica", isotretinoina: false, _updated: `${day(-95)}T10:20`, _by: "Dra. Camila Rocha" };
    sp.notes = "Prefere horários no fim da tarde.";
    at(new Date(`${day(-95)}T11:10`).getTime());
    log(sp.id, "nota", "Plano combinado: 3 sessões de bioestimulador com intervalo de 90 dias. Retorno para reavaliar flacidez.");
    D.photos.push({ id: nextId(), patient_id: sp.id, label: "antes", caption: "Frontal", taken_at: day(-95), data: face(false) },
      { id: nextId(), patient_id: sp.id, label: "depois", caption: "Frontal, 90 dias", taken_at: day(-2), data: face(true) });

    // histórico de conversas do WhatsApp (aparece ao conectar)
    const rec = "Larissa (recepção)";
    const talk = (p, startMs, lines, unread = false) => {
      const c = newChat(p.phone, p.name, p.id);
      let ms = startMs;
      for (const [dir, text] of lines) {
        at(ms); const m = pushMsg(c, dir, text, dir === "out" ? rec : null);
        if (m.status) m.status = "lida";
        ms += int(3, 40) * 60000;
      }
      if (!unread) c.unread = 0;
    };
    const P = s => D.patients.filter(p => p.stage === s);
    const price = n => procs[n] ? procs[n].price.toLocaleString("pt-BR") : "";
    P("novo").slice(0, 4).forEach((p, i) => talk(p, Date.now() - int(1, 30) * 3600000 * (i + 1), [
      ["in", [`Oi! Vi o anúncio de ${p.interest?.toLowerCase()}. Quanto custa?`, `Boa tarde, vocês fazem ${p.interest?.toLowerCase()}?`,
        `Olá! Gostaria de mais informações sobre ${p.interest?.toLowerCase()}.`, "Oi, ainda tem horário essa semana?"][i]]], true));
    P("contato").filter(p => !D.appointments.some(a => a.patient_id === p.id)).slice(0, 4).forEach(p => talk(p, born[p.id] + 2 * 3600000, [
      ["in", `Oi, qual o valor de ${p.interest?.toLowerCase() || "uma avaliação"}?`],
      ["out", `Olá, ${p.name.split(" ")[0]}! Tudo bem? ${p.interest && price(p.interest) ? `${p.interest} fica a partir de R$ ${price(p.interest)}. ` : ""}Antes indicamos uma avaliação com a Dra. Camila, para montar o plano certo para você. Quer que eu veja um horário?`],
      ["in", "Vou ver minha agenda e te falo, obrigada!"]]));
    P("agendado").slice(0, 5).forEach(p => {
      const a = D.appointments.find(x => x.patient_id === p.id && x.status !== "cancelado");
      if (!a) return;
      const lines = [["in", "Oi! Queria marcar uma avaliação."], ["out", `Claro! Tenho ${br(a.starts_at).slice(0, 5)} às ${a.starts_at.slice(11, 16)} com a Dra. Camila. Pode ser?`], ["in", "Pode sim!"],
        ["out", "Prontinho, agendado. Um dia antes eu te mando a confirmação."]];
      if (a.status === "confirmado") lines.push(["out", `Olá, ${p.name.split(" ")[0]}! Confirmando sua avaliação amanhã às ${a.starts_at.slice(11, 16)}. Podemos confirmar?`], ["in", "Confirmado, até amanhã!"]);
      talk(p, new Date(a.created_at + "Z").getTime(), lines);
    });
    talk(sp, Date.now() - 2 * DAY, [["out", `Olá, ${sp.name.split(" ")[0]}! Passando para saber como você está depois da sessão de Bioestimulador de colágeno.`],
      ["in", "Oi! Estou amando, a pele está bem mais firme. Já posso marcar a próxima sessão?"]], true);

    CLOCK = null;
    // lembretes antigos já teriam sido tratados pela equipe
    D.followups.forEach(f => {
      if (f.due_date < day(-3) || (f.kind === "pos_procedimento" && f.due_date < t)) { f.status = "feito"; f.done_at = nowUtc(); }
    });
    D.seededOn = t;
  }
  // ilustração neutra no lugar de fotos reais
  function face(after) {
    const skin = after ? "#f1c9a8" : "#e6b896", line = after ? "rgba(120,70,40,.12)" : "rgba(120,70,40,.35)";
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 400"><defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${after ? "#e8f4ef" : "#eeeae6"}"/><stop offset="1" stop-color="${after ? "#cfe6dc" : "#d9d3cc"}"/></linearGradient></defs>
      <rect width="300" height="400" fill="url(#g)"/><path d="M60 400c10-70 50-95 90-95s80 25 90 95z" fill="#0b7a5c" opacity=".55"/>
      <rect x="128" y="250" width="44" height="60" fill="${skin}"/><ellipse cx="150" cy="185" rx="78" ry="98" fill="${skin}"/>
      <path d="M72 170c0-80 40-112 78-112s80 30 80 112c-12-38-40-60-80-62-40 2-66 24-78 62z" fill="#4a2e1f"/>
      <path d="M110 135h80M112 145h76" stroke="${line}" stroke-width="2.5" fill="none"/>
      <ellipse cx="122" cy="180" rx="11" ry="6" fill="#3b2a20"/><ellipse cx="178" cy="180" rx="11" ry="6" fill="#3b2a20"/>
      <path d="M100 205q10 8 22 6M200 205q-10 8-22 6" stroke="${line}" stroke-width="2" fill="none"/>
      <path d="M150 190v30" stroke="rgba(120,70,40,.25)" stroke-width="2" fill="none"/>
      <path d="M128 245q22 ${after ? 12 : 8} 44 0" stroke="#b5675b" stroke-width="5" fill="none" stroke-linecap="round"/>
      <path d="M112 232q-6 12 2 24M188 232q6 12-2 24" stroke="${line}" stroke-width="2" fill="none"/></svg>`;
    return "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
  }

  // ---------------------------------------------------------------- inicialização
  function load() {
    try { D = JSON.parse(localStorage.getItem(KEY) || "null"); } catch { D = null; }
    // a demonstração é recriada a cada dia, para as datas (agenda, retornos) estarem sempre atuais
    if (!D || D.seededOn !== today()) { seed(); save(); }
  }
  load();

  return {
    async handle(method, url, body) {
      const u = new URL(url, "http://x");
      for (const [m, re, fn] of R) {
        const hit = m === method && u.pathname.match(re);
        if (hit) {
          const out = await fn(body || {}, hit[1] ? +hit[1] : undefined, u.searchParams);
          if (method !== "GET") save();
          return out;
        }
      }
      fail(404, "Rota não encontrada: " + u.pathname);
    },
    photo: id => D.photos.find(f => f.id === +id)?.data || "",
    reset() { seed(); D.loggedIn = true; save(); },
    csv() {
      const rows = listPatients().map(p => [p.id, p.name, p.phone, p.email, p.birth_date, p.source, p.campaign, p.interest, STAGE_LABEL[p.stage], p.lost_reason, p.last_visit, String(p.total_spent).replace(".", ",")]);
      return [["ID", "Nome", "Telefone", "E-mail", "Nascimento", "Origem", "Campanha", "Interesse", "Etapa", "Motivo da perda", "Última visita", "Total gasto"], ...rows]
        .map(r => r.map(v => v == null ? "" : /[;"\n]/.test(v) ? `"${String(v).replace(/"/g, '""')}"` : v).join(";")).join("\n");
    },
  };
})();
