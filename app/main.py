"""CRM para clínicas médicas e estéticas: funil de leads, agenda, ficha do paciente e pós-venda.

Várias clínicas no mesmo servidor: cada usuário pertence a uma clínica e só vê os dados dela.
"""
import csv
import io
import json
import os
import re
import secrets
import uuid
from contextlib import asynccontextmanager
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

from fastapi import Depends, FastAPI, File, Form, HTTPException, Request, Response, UploadFile
from fastapi.responses import FileResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from . import db
from .auth import (COOKIE, COOKIE_SECURE, ROLES, SESSION_DAYS, check_password, create_session,
                   current_user, delete_session, hash_password, require_admin)
from .db import conn, insert, one, rows

BASE = Path(__file__).resolve().parent.parent
UPLOAD_DIR = Path(os.getenv("UPLOAD_DIR", str(BASE / "uploads")))
ALLOW_SIGNUP = os.getenv("ALLOW_SIGNUP", "true").lower() == "true"
MAX_PHOTO_BYTES = 10 * 1024 * 1024
PHOTO_TYPES = {"image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/heic": "heic"}

STAGES = [
    ("novo", "Novo lead"),
    ("contato", "Em contato"),
    ("agendado", "Avaliação agendada"),
    ("avaliado", "Compareceu"),
    ("fechado", "Paciente (fechou)"),
    ("perdido", "Perdido"),
]
STAGE_KEYS = [s for s, _ in STAGES]
STAGE_LABEL = dict(STAGES)
APPT_STATUS = {"agendado", "confirmado", "compareceu", "faltou", "cancelado"}
APPT_KINDS = {"avaliacao", "procedimento", "retorno"}
FU_KINDS = {"retorno", "pos_procedimento", "reativacao", "personalizado"}

DEFAULT_SETTINGS = {
    "timezone": "America/Sao_Paulo",
    "inactive_days": 180,
    "posprocedure_days": 2,
    "sources": ["Instagram", "Facebook/Instagram Ads", "Google", "Indicação", "WhatsApp", "Site", "Passante"],
    "lost_reasons": ["Preço", "Não respondeu", "Escolheu outra clínica", "Só pesquisando", "Contraindicação", "Outro"],
    "templates": {
        "confirmacao": "Olá, {nome}! Aqui é da {clinica}. Confirmando seu horário de {procedimento} em {data} às {hora} com {profissional}. Podemos confirmar?",
        "retorno": "Olá, {nome}! Tudo bem? Já está chegando a hora do seu retorno de {procedimento}. Quer que eu veja um horário para você?",
        "pos_procedimento": "Olá, {nome}! Passando para saber como você está depois da sessão de {procedimento}. Qualquer dúvida, estamos à disposição.",
        "aniversario": "Feliz aniversário, {nome}! A equipe da {clinica} deseja um dia maravilhoso.",
        "reativacao": "Olá, {nome}! Sentimos sua falta aqui na {clinica}. Que tal agendar uma avaliação para cuidar de você?",
        "lead": "Olá, {nome}! Aqui é da {clinica}. Vi seu interesse em {procedimento}. Posso te ajudar a agendar uma avaliação?",
    },
}

STARTER_PROCEDURES = [
    ("Avaliação", 30, 0, 0),
    ("Toxina botulínica", 45, 1200, 120),
    ("Preenchimento labial", 60, 1500, 270),
    ("Bioestimulador de colágeno", 60, 2500, 90),
    ("Limpeza de pele", 60, 250, 30),
    ("Peeling químico", 45, 400, 30),
]

@asynccontextmanager
async def lifespan(_app):
    db.init_db()
    UPLOAD_DIR.mkdir(parents=True, exist_ok=True)
    yield


app = FastAPI(title="CRM Clínicas", lifespan=lifespan)


# ---------------------------------------------------------------- utilidades

def now_utc() -> str:
    return datetime.now(timezone.utc).replace(tzinfo=None).isoformat(timespec="seconds")


def clinic_settings(c, clinic_id: int) -> dict:
    r = one(c.execute("SELECT name, settings FROM clinics WHERE id = ?", (clinic_id,)))
    s = json.loads(json.dumps(DEFAULT_SETTINGS))
    stored = json.loads(r["settings"] or "{}")
    templates = {**s["templates"], **stored.get("templates", {})}
    s.update(stored)
    s["templates"] = templates
    s["clinic_name"] = r["name"]
    return s


def local_now(settings: dict) -> datetime:
    try:
        tz = ZoneInfo(settings.get("timezone") or "America/Sao_Paulo")
    except Exception:
        tz = ZoneInfo("America/Sao_Paulo")
    return datetime.now(tz).replace(tzinfo=None)


def phone_digits(phone: str | None) -> str:
    return re.sub(r"\D", "", phone or "")


def parse_dt(value: str) -> datetime:
    try:
        return datetime.fromisoformat(value)
    except (TypeError, ValueError):
        raise HTTPException(422, "Data/hora inválida")


def parse_date(value: str | None) -> str | None:
    if not value:
        return None
    try:
        return date.fromisoformat(value[:10]).isoformat()
    except ValueError:
        raise HTTPException(422, "Data inválida")


def log(c, clinic_id: int, patient_id: int, user_id: int | None, kind: str, text: str) -> None:
    c.execute("INSERT INTO activities (clinic_id, patient_id, user_id, kind, text, created_at) VALUES (?,?,?,?,?,?)",
              (clinic_id, patient_id, user_id, kind, text, now_utc()))


def get_owned(c, table: str, item_id: int | None, clinic_id: int, label: str) -> dict | None:
    if item_id is None:
        return None
    r = one(c.execute(f"SELECT * FROM {table} WHERE id = ? AND clinic_id = ?", (item_id, clinic_id)))
    if not r:
        raise HTTPException(404, f"{label} não encontrado(a)")
    return r


def set_stage(c, user: dict, patient: dict, stage: str, lost_reason: str | None = None) -> None:
    if patient["stage"] == stage:
        return
    c.execute("UPDATE patients SET stage = ?, lost_reason = ?, stage_changed_at = ?, updated_at = ? WHERE id = ?",
              (stage, lost_reason if stage == "perdido" else None, now_utc(), now_utc(), patient["id"]))
    text = f"Etapa: {STAGE_LABEL[patient['stage']]} → {STAGE_LABEL[stage]}"
    if stage == "perdido" and lost_reason:
        text += f" (motivo: {lost_reason})"
    log(c, user["clinic_id"], patient["id"], user["id"], "etapa", text)
    patient["stage"] = stage


def fmt_br(d: str) -> str:
    return f"{d[8:10]}/{d[5:7]}/{d[0:4]}"


# ---------------------------------------------------------------- autenticação

class SignupIn(BaseModel):
    clinic_name: str = Field(min_length=2, max_length=120)
    name: str = Field(min_length=2, max_length=120)
    email: str = Field(min_length=5, max_length=200)
    password: str = Field(min_length=6, max_length=200)


class LoginIn(BaseModel):
    email: str
    password: str


def _set_cookie(resp: Response, token: str) -> None:
    resp.set_cookie(COOKIE, token, max_age=SESSION_DAYS * 86400, httponly=True, samesite="lax", secure=COOKIE_SECURE)


@app.get("/api/auth/config")
def auth_config():
    return {"allow_signup": ALLOW_SIGNUP}


@app.post("/api/auth/signup")
def signup(body: SignupIn, response: Response):
    if not ALLOW_SIGNUP:
        raise HTTPException(403, "Cadastro de novas clínicas desativado")
    email = body.email.strip().lower()
    with conn() as c:
        if one(c.execute("SELECT id FROM users WHERE email = ?", (email,))):
            raise HTTPException(409, "Este e-mail já tem conta")
        clinic_id = insert(c, "INSERT INTO clinics (name, settings, api_key, created_at) VALUES (?,?,?,?)",
                           (body.clinic_name.strip(), "{}", secrets.token_urlsafe(24), now_utc()))
        user_id = insert(c, "INSERT INTO users (clinic_id, name, email, password_hash, role, created_at) "
                            "VALUES (?,?,?,?,?,?)",
                         (clinic_id, body.name.strip(), email, hash_password(body.password), "admin", now_utc()))
        for name, dur, price, ret in STARTER_PROCEDURES:
            c.execute("INSERT INTO procedures (clinic_id, name, duration_min, price, return_days) VALUES (?,?,?,?,?)",
                      (clinic_id, name, dur, price, ret))
        c.execute("INSERT INTO professionals (clinic_id, name, specialty, color) VALUES (?,?,?,?)",
                  (clinic_id, body.name.strip(), "", "#7c5cff"))
    _set_cookie(response, create_session(user_id))
    return {"ok": True}


@app.post("/api/auth/login")
def login(body: LoginIn, response: Response):
    with conn() as c:
        u = one(c.execute("SELECT id, password_hash, active FROM users WHERE email = ?", (body.email.strip().lower(),)))
    if not u or not u["active"] or not check_password(body.password, u["password_hash"]):
        raise HTTPException(401, "E-mail ou senha incorretos")
    _set_cookie(response, create_session(u["id"]))
    return {"ok": True}


@app.post("/api/auth/logout")
def logout(request: Request, response: Response):
    token = request.cookies.get(COOKIE)
    if token:
        delete_session(token)
    response.delete_cookie(COOKIE)
    return {"ok": True}


@app.get("/api/me")
def me(user: dict = Depends(current_user)):
    with conn() as c:
        s = clinic_settings(c, user["clinic_id"])
        pros = rows(c.execute("SELECT * FROM professionals WHERE clinic_id = ? ORDER BY active DESC, name",
                              (user["clinic_id"],)))
        procs = rows(c.execute("SELECT * FROM procedures WHERE clinic_id = ? ORDER BY active DESC, name",
                               (user["clinic_id"],)))
    s.pop("api_key", None)
    return {"user": user, "settings": s, "professionals": pros, "procedures": procs,
            "stages": [{"key": k, "label": v} for k, v in STAGES], "today": local_now(s).date().isoformat()}


# ---------------------------------------------------------------- configurações

class SettingsIn(BaseModel):
    clinic_name: str | None = None
    timezone: str | None = None
    inactive_days: int | None = Field(default=None, ge=30, le=1000)
    posprocedure_days: int | None = Field(default=None, ge=0, le=60)
    sources: list[str] | None = None
    lost_reasons: list[str] | None = None
    templates: dict[str, str] | None = None


@app.put("/api/settings")
def update_settings(body: SettingsIn, user: dict = Depends(current_user)):
    require_admin(user)
    if body.timezone:
        try:
            ZoneInfo(body.timezone)
        except Exception:
            raise HTTPException(422, "Fuso horário inválido")
    with conn() as c:
        r = one(c.execute("SELECT settings FROM clinics WHERE id = ?", (user["clinic_id"],)))
        stored = json.loads(r["settings"] or "{}")
        data = body.model_dump(exclude_none=True)
        name = data.pop("clinic_name", None)
        if "templates" in data:
            data["templates"] = {k: v for k, v in data["templates"].items() if k in DEFAULT_SETTINGS["templates"]}
        stored.update(data)
        c.execute("UPDATE clinics SET settings = ? WHERE id = ?", (json.dumps(stored), user["clinic_id"]))
        if name and name.strip():
            c.execute("UPDATE clinics SET name = ? WHERE id = ?", (name.strip(), user["clinic_id"]))
    return {"ok": True}


@app.get("/api/settings/api-key")
def get_api_key(user: dict = Depends(current_user)):
    require_admin(user)
    with conn() as c:
        return {"api_key": one(c.execute("SELECT api_key FROM clinics WHERE id = ?", (user["clinic_id"],)))["api_key"]}


@app.post("/api/settings/api-key")
def rotate_api_key(user: dict = Depends(current_user)):
    require_admin(user)
    key = secrets.token_urlsafe(24)
    with conn() as c:
        c.execute("UPDATE clinics SET api_key = ? WHERE id = ?", (key, user["clinic_id"]))
    return {"api_key": key}


# ---------------------------------------------------------------- equipe

class UserIn(BaseModel):
    name: str = Field(min_length=2, max_length=120)
    email: str = Field(min_length=5, max_length=200)
    role: str = "recepcao"
    password: str | None = Field(default=None, max_length=200)
    active: bool = True


@app.get("/api/users")
def list_users(user: dict = Depends(current_user)):
    require_admin(user)
    with conn() as c:
        return rows(c.execute("SELECT id, name, email, role, active, created_at FROM users WHERE clinic_id = ? "
                              "ORDER BY active DESC, name", (user["clinic_id"],)))


@app.post("/api/users")
def create_user(body: UserIn, user: dict = Depends(current_user)):
    require_admin(user)
    if body.role not in ROLES:
        raise HTTPException(422, "Perfil inválido")
    if not body.password or len(body.password) < 6:
        raise HTTPException(422, "A senha precisa ter ao menos 6 caracteres")
    try:
        with conn() as c:
            uid = insert(c, "INSERT INTO users (clinic_id, name, email, password_hash, role, created_at) "
                            "VALUES (?,?,?,?,?,?)",
                         (user["clinic_id"], body.name.strip(), body.email.strip().lower(),
                          hash_password(body.password), body.role, now_utc()))
    except db.INTEGRITY_ERRORS:
        raise HTTPException(409, "Este e-mail já tem conta")
    return {"id": uid}


@app.put("/api/users/{uid}")
def update_user(uid: int, body: UserIn, user: dict = Depends(current_user)):
    require_admin(user)
    if body.role not in ROLES:
        raise HTTPException(422, "Perfil inválido")
    if uid == user["id"] and (not body.active or body.role != "admin"):
        raise HTTPException(422, "Você não pode desativar nem rebaixar a própria conta")
    try:
        with conn() as c:
            get_owned(c, "users", uid, user["clinic_id"], "Usuário")
            c.execute("UPDATE users SET name = ?, email = ?, role = ?, active = ? WHERE id = ?",
                      (body.name.strip(), body.email.strip().lower(), body.role, int(body.active), uid))
            if body.password:
                if len(body.password) < 6:
                    raise HTTPException(422, "A senha precisa ter ao menos 6 caracteres")
                c.execute("UPDATE users SET password_hash = ? WHERE id = ?", (hash_password(body.password), uid))
            if not body.active:
                c.execute("DELETE FROM sessions WHERE user_id = ?", (uid,))
    except db.INTEGRITY_ERRORS:
        raise HTTPException(409, "Este e-mail já tem conta")
    return {"ok": True}


# ---------------------------------------------------------------- profissionais e procedimentos

class ProfessionalIn(BaseModel):
    name: str = Field(min_length=2, max_length=120)
    specialty: str | None = None
    color: str | None = "#7c5cff"
    active: bool = True


class ProcedureIn(BaseModel):
    name: str = Field(min_length=2, max_length=120)
    duration_min: int = Field(default=60, ge=5, le=600)
    price: float = Field(default=0, ge=0)
    return_days: int = Field(default=0, ge=0, le=1000)
    active: bool = True


@app.post("/api/professionals")
def create_professional(body: ProfessionalIn, user: dict = Depends(current_user)):
    require_admin(user)
    with conn() as c:
        return {"id": insert(c, "INSERT INTO professionals (clinic_id, name, specialty, color, active) VALUES (?,?,?,?,?)",
                             (user["clinic_id"], body.name.strip(), body.specialty, body.color, int(body.active)))}


@app.put("/api/professionals/{pid}")
def update_professional(pid: int, body: ProfessionalIn, user: dict = Depends(current_user)):
    require_admin(user)
    with conn() as c:
        get_owned(c, "professionals", pid, user["clinic_id"], "Profissional")
        c.execute("UPDATE professionals SET name = ?, specialty = ?, color = ?, active = ? WHERE id = ?",
                  (body.name.strip(), body.specialty, body.color, int(body.active), pid))
    return {"ok": True}


@app.post("/api/procedures")
def create_procedure(body: ProcedureIn, user: dict = Depends(current_user)):
    require_admin(user)
    with conn() as c:
        return {"id": insert(c, "INSERT INTO procedures (clinic_id, name, duration_min, price, return_days, active) "
                                "VALUES (?,?,?,?,?,?)",
                             (user["clinic_id"], body.name.strip(), body.duration_min, body.price,
                              body.return_days, int(body.active)))}


@app.put("/api/procedures/{pid}")
def update_procedure(pid: int, body: ProcedureIn, user: dict = Depends(current_user)):
    require_admin(user)
    with conn() as c:
        get_owned(c, "procedures", pid, user["clinic_id"], "Procedimento")
        c.execute("UPDATE procedures SET name = ?, duration_min = ?, price = ?, return_days = ?, active = ? "
                  "WHERE id = ?", (body.name.strip(), body.duration_min, body.price, body.return_days,
                                   int(body.active), pid))
    return {"ok": True}


# ---------------------------------------------------------------- pacientes e leads

class PatientIn(BaseModel):
    name: str = Field(min_length=2, max_length=160)
    phone: str | None = None
    email: str | None = None
    birth_date: str | None = None
    cpf: str | None = None
    gender: str | None = None
    address: str | None = None
    source: str | None = None
    campaign: str | None = None
    interest: str | None = None
    notes: str | None = None
    stage: str | None = None
    consent_lgpd: bool | None = None
    anamnese: dict | None = None


PATIENT_FIELDS = ["name", "phone", "email", "birth_date", "cpf", "gender", "address", "source", "campaign",
                  "interest", "notes"]


def _find_by_phone(c, clinic_id: int, phone: str | None, exclude_id: int | None = None) -> dict | None:
    digits = phone_digits(phone)
    if len(digits) < 8:
        return None
    tail = digits[-8:]
    for p in rows(c.execute("SELECT id, name, phone FROM patients WHERE clinic_id = ? AND phone LIKE ?",
                            (clinic_id, f"%{tail[-4:]}%"))):
        if phone_digits(p["phone"]).endswith(tail) and p["id"] != exclude_id:
            return p
    return None


@app.get("/api/patients")
def list_patients(q: str = "", stage: str = "", view: str = "", user: dict = Depends(current_user)):
    cid = user["clinic_id"]
    sql = ("SELECT p.id, p.name, p.phone, p.email, p.source, p.campaign, p.interest, p.stage, p.lost_reason, "
           "p.birth_date, p.created_at, p.stage_changed_at, "
           "(SELECT MAX(date) FROM treatments t WHERE t.patient_id = p.id) AS last_visit, "
           "(SELECT MIN(starts_at) FROM appointments a WHERE a.patient_id = p.id AND a.starts_at >= ? "
           "  AND a.status IN ('agendado','confirmado')) AS next_appointment, "
           "(SELECT COALESCE(SUM(value),0) FROM treatments t WHERE t.patient_id = p.id) AS total_spent "
           "FROM patients p WHERE p.clinic_id = ?")
    with conn() as c:
        s = clinic_settings(c, cid)
        args: list = [local_now(s).isoformat(timespec="minutes"), cid]
        if q.strip():
            like = f"%{q.strip().lower()}%"
            digits = phone_digits(q)
            sql += " AND (LOWER(p.name) LIKE ? OR LOWER(COALESCE(p.email,'')) LIKE ?"
            args += [like, like]
            if digits:
                sql += " OR p.phone LIKE ? OR p.cpf LIKE ?"
                args += [f"%{digits}%", f"%{digits}%"]
            sql += ")"
        if stage in STAGE_KEYS:
            sql += " AND p.stage = ?"
            args.append(stage)
        if view == "funnel":
            # Fechados e perdidos aparecem no funil só por 30 dias, para não lotar as colunas.
            cutoff = (datetime.now(timezone.utc).replace(tzinfo=None) - timedelta(days=30)).isoformat(timespec="seconds")
            sql += " AND (p.stage NOT IN ('fechado','perdido') OR p.stage_changed_at >= ?)"
            args.append(cutoff)
        sql += " ORDER BY p.stage_changed_at DESC LIMIT 1000"
        return rows(c.execute(sql, args))


def _patient_args(body: PatientIn) -> dict:
    data = {k: (getattr(body, k).strip() if isinstance(getattr(body, k), str) else getattr(body, k))
            for k in PATIENT_FIELDS}
    data = {k: (v or None) for k, v in data.items()}
    data["name"] = body.name.strip()
    data["birth_date"] = parse_date(body.birth_date)
    return data


@app.post("/api/patients")
def create_patient(body: PatientIn, user: dict = Depends(current_user)):
    data = _patient_args(body)
    stage = body.stage if body.stage in STAGE_KEYS else "novo"
    with conn() as c:
        dup = _find_by_phone(c, user["clinic_id"], data["phone"])
        if dup:
            raise HTTPException(409, f"Já existe cadastro com este telefone: {dup['name']} (#{dup['id']})")
        now = now_utc()
        pid = insert(c, f"INSERT INTO patients (clinic_id, {', '.join(PATIENT_FIELDS)}, stage, anamnese, consent_lgpd, "
                        f"owner_user_id, created_at, updated_at, stage_changed_at) "
                        f"VALUES (?, {', '.join('?' for _ in PATIENT_FIELDS)}, ?, ?, ?, ?, ?, ?, ?)",
                     (user["clinic_id"], *[data[k] for k in PATIENT_FIELDS], stage,
                      json.dumps(body.anamnese or {}), int(bool(body.consent_lgpd)), user["id"], now, now, now))
        log(c, user["clinic_id"], pid, user["id"], "cadastro",
            f"Cadastrado como {STAGE_LABEL[stage]}" + (f" (origem: {data['source']})" if data["source"] else ""))
    return {"id": pid}


@app.get("/api/patients/export.csv")
def export_patients(user: dict = Depends(current_user)):
    require_admin(user)
    with conn() as c:
        data = rows(c.execute(
            "SELECT p.id, p.name, p.phone, p.email, p.birth_date, p.cpf, p.source, p.campaign, p.interest, p.stage, "
            "p.lost_reason, p.created_at, (SELECT MAX(date) FROM treatments t WHERE t.patient_id = p.id) AS ultima_visita, "
            "(SELECT COALESCE(SUM(value),0) FROM treatments t WHERE t.patient_id = p.id) AS total_gasto "
            "FROM patients p WHERE p.clinic_id = ? ORDER BY p.name", (user["clinic_id"],)))
    buf = io.StringIO()
    buf.write("﻿")
    w = csv.writer(buf, delimiter=";")
    w.writerow(["ID", "Nome", "Telefone", "E-mail", "Nascimento", "CPF", "Origem", "Campanha", "Interesse",
                "Etapa", "Motivo da perda", "Cadastro", "Última visita", "Total gasto"])
    for r in data:
        r["stage"] = STAGE_LABEL.get(r["stage"], r["stage"])
        r["total_gasto"] = f"{r['total_gasto']:.2f}".replace(".", ",")
        w.writerow(list(r.values()))
    return StreamingResponse(iter([buf.getvalue()]), media_type="text/csv; charset=utf-8",
                             headers={"Content-Disposition": "attachment; filename=pacientes.csv"})


@app.get("/api/patients/{pid}")
def get_patient(pid: int, user: dict = Depends(current_user)):
    cid = user["clinic_id"]
    with conn() as c:
        p = get_owned(c, "patients", pid, cid, "Paciente")
        p["anamnese"] = json.loads(p["anamnese"] or "{}")
        p["appointments"] = rows(c.execute(
            "SELECT a.*, pr.name AS procedure_name, pf.name AS professional_name FROM appointments a "
            "LEFT JOIN procedures pr ON pr.id = a.procedure_id LEFT JOIN professionals pf ON pf.id = a.professional_id "
            "WHERE a.patient_id = ? ORDER BY a.starts_at DESC", (pid,)))
        p["treatments"] = rows(c.execute(
            "SELECT t.*, pr.name AS procedure_name, pf.name AS professional_name FROM treatments t "
            "LEFT JOIN procedures pr ON pr.id = t.procedure_id LEFT JOIN professionals pf ON pf.id = t.professional_id "
            "WHERE t.patient_id = ? ORDER BY t.date DESC, t.id DESC", (pid,)))
        p["followups"] = rows(c.execute(
            "SELECT f.*, pr.name AS procedure_name FROM followups f LEFT JOIN treatments t ON t.id = f.treatment_id "
            "LEFT JOIN procedures pr ON pr.id = t.procedure_id WHERE f.patient_id = ? "
            "ORDER BY f.status = 'pendente' DESC, f.due_date", (pid,)))
        p["activities"] = rows(c.execute(
            "SELECT a.*, u.name AS user_name FROM activities a LEFT JOIN users u ON u.id = a.user_id "
            "WHERE a.patient_id = ? ORDER BY a.created_at DESC, a.id DESC LIMIT 200", (pid,)))
        p["photos"] = rows(c.execute("SELECT id, label, caption, taken_at FROM photos WHERE patient_id = ? "
                                     "ORDER BY taken_at DESC, id DESC", (pid,)))
    return p


@app.put("/api/patients/{pid}")
def update_patient(pid: int, body: PatientIn, user: dict = Depends(current_user)):
    data = _patient_args(body)
    with conn() as c:
        p = get_owned(c, "patients", pid, user["clinic_id"], "Paciente")
        dup = _find_by_phone(c, user["clinic_id"], data["phone"], exclude_id=pid)
        if dup:
            raise HTTPException(409, f"Já existe cadastro com este telefone: {dup['name']} (#{dup['id']})")
        sets = ", ".join(f"{k} = ?" for k in PATIENT_FIELDS)
        args = [data[k] for k in PATIENT_FIELDS]
        if body.anamnese is not None:
            sets += ", anamnese = ?"
            args.append(json.dumps(body.anamnese))
        if body.consent_lgpd is not None:
            sets += ", consent_lgpd = ?"
            args.append(int(body.consent_lgpd))
        c.execute(f"UPDATE patients SET {sets}, updated_at = ? WHERE id = ?", (*args, now_utc(), pid))
        if body.consent_lgpd and not p["consent_lgpd"]:
            log(c, user["clinic_id"], pid, user["id"], "lgpd", "Consentimento LGPD registrado")
    return {"ok": True}


@app.delete("/api/patients/{pid}")
def delete_patient(pid: int, user: dict = Depends(current_user)):
    """Exclusão definitiva (pedido do titular pela LGPD). Só administradores."""
    require_admin(user)
    with conn() as c:
        get_owned(c, "patients", pid, user["clinic_id"], "Paciente")
        files = [r["filename"] for r in rows(c.execute("SELECT filename FROM photos WHERE patient_id = ?", (pid,)))]
        for t in ("photos", "activities", "followups", "treatments", "appointments"):
            c.execute(f"DELETE FROM {t} WHERE patient_id = ?", (pid,))
        c.execute("DELETE FROM patients WHERE id = ?", (pid,))
    for f in files:
        (UPLOAD_DIR / f).unlink(missing_ok=True)
    return {"ok": True}


class StageIn(BaseModel):
    stage: str
    lost_reason: str | None = None


@app.post("/api/patients/{pid}/stage")
def change_stage(pid: int, body: StageIn, user: dict = Depends(current_user)):
    if body.stage not in STAGE_KEYS:
        raise HTTPException(422, "Etapa inválida")
    with conn() as c:
        p = get_owned(c, "patients", pid, user["clinic_id"], "Paciente")
        set_stage(c, user, p, body.stage, body.lost_reason)
    return {"ok": True}


class NoteIn(BaseModel):
    text: str = Field(min_length=1, max_length=5000)
    kind: str = "nota"


@app.post("/api/patients/{pid}/notes")
def add_note(pid: int, body: NoteIn, user: dict = Depends(current_user)):
    kinds = {"nota": None, "aniversario": "Mensagem de aniversário enviada",
             "reativacao": "Mensagem de reativação enviada", "whatsapp": None, "ligacao": None}
    if body.kind not in kinds:
        raise HTTPException(422, "Tipo inválido")
    with conn() as c:
        p = get_owned(c, "patients", pid, user["clinic_id"], "Paciente")
        log(c, user["clinic_id"], pid, user["id"], body.kind, body.text)
        if body.kind in ("whatsapp", "ligacao") and p["stage"] == "novo":
            set_stage(c, user, p, "contato")
    return {"ok": True}


# ---------------------------------------------------------------- fotos

@app.post("/api/patients/{pid}/photos")
async def upload_photo(pid: int, file: UploadFile = File(...), label: str = Form("antes"),
                       caption: str = Form(""), taken_at: str = Form(""), user: dict = Depends(current_user)):
    ext = PHOTO_TYPES.get(file.content_type or "")
    if not ext:
        raise HTTPException(422, "Envie uma imagem JPG, PNG, WEBP ou HEIC")
    content = await file.read(MAX_PHOTO_BYTES + 1)
    if len(content) > MAX_PHOTO_BYTES:
        raise HTTPException(413, "Imagem maior que 10 MB")
    if label not in ("antes", "depois", "outro"):
        label = "outro"
    with conn() as c:
        get_owned(c, "patients", pid, user["clinic_id"], "Paciente")
        s = clinic_settings(c, user["clinic_id"])
        rel = f"{user['clinic_id']}/{uuid.uuid4().hex}.{ext}"
        dest = UPLOAD_DIR / rel
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_bytes(content)
        photo_id = insert(c, "INSERT INTO photos (clinic_id, patient_id, filename, content_type, label, caption, "
                             "taken_at, created_at) VALUES (?,?,?,?,?,?,?,?)",
                          (user["clinic_id"], pid, rel, file.content_type, label, caption.strip() or None,
                           parse_date(taken_at) or local_now(s).date().isoformat(), now_utc()))
        log(c, user["clinic_id"], pid, user["id"], "foto", f"Foto adicionada ({label})")
    return {"id": photo_id}


@app.get("/api/photos/{photo_id}")
def get_photo(photo_id: int, user: dict = Depends(current_user)):
    with conn() as c:
        ph = get_owned(c, "photos", photo_id, user["clinic_id"], "Foto")
    path = UPLOAD_DIR / ph["filename"]
    if not path.exists():
        raise HTTPException(404, "Arquivo não encontrado")
    return FileResponse(path, media_type=ph["content_type"], headers={"Cache-Control": "private, max-age=3600"})


@app.delete("/api/photos/{photo_id}")
def delete_photo(photo_id: int, user: dict = Depends(current_user)):
    with conn() as c:
        ph = get_owned(c, "photos", photo_id, user["clinic_id"], "Foto")
        c.execute("DELETE FROM photos WHERE id = ?", (photo_id,))
        log(c, user["clinic_id"], ph["patient_id"], user["id"], "foto", f"Foto removida ({ph['label']})")
    (UPLOAD_DIR / ph["filename"]).unlink(missing_ok=True)
    return {"ok": True}


# ---------------------------------------------------------------- agenda

class AppointmentIn(BaseModel):
    patient_id: int
    professional_id: int | None = None
    procedure_id: int | None = None
    kind: str = "procedimento"
    starts_at: str
    duration_min: int | None = Field(default=None, ge=5, le=600)
    price: float | None = Field(default=None, ge=0)
    notes: str | None = None


class StatusIn(BaseModel):
    status: str


def _check_conflict(c, clinic_id: int, professional_id: int | None, start: str, end: str, exclude: int = 0):
    if not professional_id:
        return
    clash = one(c.execute(
        "SELECT a.starts_at, p.name FROM appointments a JOIN patients p ON p.id = a.patient_id "
        "WHERE a.clinic_id = ? AND a.professional_id = ? AND a.id != ? AND a.status != 'cancelado' "
        "AND a.starts_at < ? AND a.ends_at > ?", (clinic_id, professional_id, exclude, end, start)))
    if clash:
        raise HTTPException(409, f"Conflito: o profissional já atende {clash['name']} às {clash['starts_at'][11:16]}")


def _appt_times(c, body: AppointmentIn, proc: dict | None) -> tuple[str, str, float]:
    start = parse_dt(body.starts_at)
    duration = body.duration_min or (proc["duration_min"] if proc else 60)
    end = start + timedelta(minutes=duration)
    price = body.price if body.price is not None else (proc["price"] if proc and body.kind != "avaliacao" else 0)
    return start.isoformat(timespec="minutes"), end.isoformat(timespec="minutes"), price


@app.get("/api/appointments")
def list_appointments(start: str, end: str, professional_id: int | None = None,
                      user: dict = Depends(current_user)):
    sql = ("SELECT a.*, p.name AS patient_name, p.phone AS patient_phone, pr.name AS procedure_name, "
           "pf.name AS professional_name, pf.color AS professional_color FROM appointments a "
           "JOIN patients p ON p.id = a.patient_id LEFT JOIN procedures pr ON pr.id = a.procedure_id "
           "LEFT JOIN professionals pf ON pf.id = a.professional_id "
           "WHERE a.clinic_id = ? AND a.starts_at >= ? AND a.starts_at < ?")
    args: list = [user["clinic_id"], start, end]
    if professional_id:
        sql += " AND a.professional_id = ?"
        args.append(professional_id)
    with conn() as c:
        return rows(c.execute(sql + " ORDER BY a.starts_at", args))


@app.post("/api/appointments")
def create_appointment(body: AppointmentIn, user: dict = Depends(current_user)):
    if body.kind not in APPT_KINDS:
        raise HTTPException(422, "Tipo de atendimento inválido")
    cid = user["clinic_id"]
    with conn() as c:
        p = get_owned(c, "patients", body.patient_id, cid, "Paciente")
        get_owned(c, "professionals", body.professional_id, cid, "Profissional")
        proc = get_owned(c, "procedures", body.procedure_id, cid, "Procedimento")
        start, end, price = _appt_times(c, body, proc)
        _check_conflict(c, cid, body.professional_id, start, end)
        aid = insert(c, "INSERT INTO appointments (clinic_id, patient_id, professional_id, procedure_id, kind, starts_at, "
                        "ends_at, price, notes, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
                     (cid, p["id"], body.professional_id, body.procedure_id, body.kind, start, end, price,
                      body.notes, now_utc()))
        what = proc["name"] if proc else body.kind
        log(c, cid, p["id"], user["id"], "agenda", f"Agendado: {what} em {fmt_br(start)} às {start[11:16]}")
        if p["stage"] in ("novo", "contato"):
            set_stage(c, user, p, "agendado")
    return {"id": aid}


@app.put("/api/appointments/{aid}")
def update_appointment(aid: int, body: AppointmentIn, user: dict = Depends(current_user)):
    if body.kind not in APPT_KINDS:
        raise HTTPException(422, "Tipo de atendimento inválido")
    cid = user["clinic_id"]
    with conn() as c:
        a = get_owned(c, "appointments", aid, cid, "Agendamento")
        if body.patient_id != a["patient_id"]:
            raise HTTPException(422, "Não é possível trocar o paciente de um agendamento")
        get_owned(c, "professionals", body.professional_id, cid, "Profissional")
        proc = get_owned(c, "procedures", body.procedure_id, cid, "Procedimento")
        start, end, price = _appt_times(c, body, proc)
        _check_conflict(c, cid, body.professional_id, start, end, exclude=aid)
        c.execute("UPDATE appointments SET professional_id = ?, procedure_id = ?, kind = ?, starts_at = ?, ends_at = ?, "
                  "price = ?, notes = ? WHERE id = ?",
                  (body.professional_id, body.procedure_id, body.kind, start, end, price, body.notes, aid))
        if start != a["starts_at"]:
            log(c, cid, a["patient_id"], user["id"], "agenda",
                f"Reagendado de {fmt_br(a['starts_at'])} {a['starts_at'][11:16]} para {fmt_br(start)} {start[11:16]}")
    return {"ok": True}


@app.post("/api/appointments/{aid}/status")
def appointment_status(aid: int, body: StatusIn, user: dict = Depends(current_user)):
    if body.status not in APPT_STATUS:
        raise HTTPException(422, "Status inválido")
    cid = user["clinic_id"]
    labels = {"agendado": "Agendado", "confirmado": "Confirmado", "compareceu": "Compareceu",
              "faltou": "Faltou", "cancelado": "Cancelado"}
    with conn() as c:
        a = get_owned(c, "appointments", aid, cid, "Agendamento")
        if a["status"] == body.status:
            return {"ok": True}
        p = get_owned(c, "patients", a["patient_id"], cid, "Paciente")
        proc = get_owned(c, "procedures", a["procedure_id"], cid, "Procedimento") if a["procedure_id"] else None
        s = clinic_settings(c, cid)
        c.execute("UPDATE appointments SET status = ? WHERE id = ?", (body.status, aid))
        what = proc["name"] if proc else a["kind"]
        log(c, cid, p["id"], user["id"], "agenda",
            f"{labels[body.status]}: {what} de {fmt_br(a['starts_at'])} às {a['starts_at'][11:16]}")

        if a["status"] == "compareceu":
            # Desfez a presença: remove o procedimento registrado e os retornos ainda pendentes.
            for t in rows(c.execute("SELECT id FROM treatments WHERE appointment_id = ?", (aid,))):
                c.execute("DELETE FROM followups WHERE treatment_id = ? AND status = 'pendente'", (t["id"],))
                c.execute("DELETE FROM treatments WHERE id = ?", (t["id"],))

        if body.status == "compareceu":
            day = a["starts_at"][:10]
            if a["kind"] == "avaliacao" or not proc:
                if p["stage"] in ("novo", "contato", "agendado"):
                    set_stage(c, user, p, "avaliado")
            else:
                tid = insert(c, "INSERT INTO treatments (clinic_id, patient_id, procedure_id, professional_id, "
                                "appointment_id, date, value, created_at) VALUES (?,?,?,?,?,?,?,?)",
                             (cid, p["id"], proc["id"], a["professional_id"], aid, day, a["price"], now_utc()))
                _schedule_followups(c, cid, p["id"], tid, proc, day, s)
                if p["stage"] != "fechado":
                    set_stage(c, user, p, "fechado")
    return {"ok": True}


def _schedule_followups(c, cid: int, patient_id: int, treatment_id: int, proc: dict, day: str, s: dict) -> None:
    d = date.fromisoformat(day)
    if proc.get("return_days"):
        c.execute("INSERT INTO followups (clinic_id, patient_id, kind, due_date, treatment_id, created_at) "
                  "VALUES (?,?,?,?,?,?)", (cid, patient_id, "retorno",
                                           (d + timedelta(days=proc["return_days"])).isoformat(), treatment_id, now_utc()))
    if int(s.get("posprocedure_days") or 0) > 0:
        c.execute("INSERT INTO followups (clinic_id, patient_id, kind, due_date, treatment_id, created_at) "
                  "VALUES (?,?,?,?,?,?)", (cid, patient_id, "pos_procedimento",
                                           (d + timedelta(days=int(s["posprocedure_days"]))).isoformat(),
                                           treatment_id, now_utc()))


# ---------------------------------------------------------------- procedimentos realizados (sem agenda)

class TreatmentIn(BaseModel):
    patient_id: int
    procedure_id: int
    professional_id: int | None = None
    date: str
    value: float | None = Field(default=None, ge=0)
    notes: str | None = None


@app.post("/api/treatments")
def create_treatment(body: TreatmentIn, user: dict = Depends(current_user)):
    cid = user["clinic_id"]
    day = parse_date(body.date)
    with conn() as c:
        p = get_owned(c, "patients", body.patient_id, cid, "Paciente")
        proc = get_owned(c, "procedures", body.procedure_id, cid, "Procedimento")
        get_owned(c, "professionals", body.professional_id, cid, "Profissional")
        value = body.value if body.value is not None else proc["price"]
        tid = insert(c, "INSERT INTO treatments (clinic_id, patient_id, procedure_id, professional_id, date, value, "
                        "notes, created_at) VALUES (?,?,?,?,?,?,?,?)",
                     (cid, p["id"], proc["id"], body.professional_id, day, value, body.notes, now_utc()))
        _schedule_followups(c, cid, p["id"], tid, proc, day, clinic_settings(c, cid))
        log(c, cid, p["id"], user["id"], "procedimento", f"Procedimento registrado: {proc['name']} em {fmt_br(day)}")
        if p["stage"] != "fechado":
            set_stage(c, user, p, "fechado")
    return {"id": tid}


@app.delete("/api/treatments/{tid}")
def delete_treatment(tid: int, user: dict = Depends(current_user)):
    with conn() as c:
        t = get_owned(c, "treatments", tid, user["clinic_id"], "Procedimento")
        c.execute("DELETE FROM followups WHERE treatment_id = ? AND status = 'pendente'", (tid,))
        c.execute("DELETE FROM treatments WHERE id = ?", (tid,))
        log(c, user["clinic_id"], t["patient_id"], user["id"], "procedimento", f"Registro de procedimento removido ({fmt_br(t['date'])})")
    return {"ok": True}


# ---------------------------------------------------------------- retornos e pós-venda

class FollowupIn(BaseModel):
    patient_id: int
    kind: str = "personalizado"
    due_date: str
    note: str | None = None


class FollowupStatusIn(BaseModel):
    status: str
    due_date: str | None = None


@app.post("/api/followups")
def create_followup(body: FollowupIn, user: dict = Depends(current_user)):
    if body.kind not in FU_KINDS:
        raise HTTPException(422, "Tipo inválido")
    with conn() as c:
        get_owned(c, "patients", body.patient_id, user["clinic_id"], "Paciente")
        fid = insert(c, "INSERT INTO followups (clinic_id, patient_id, kind, due_date, note, created_at) VALUES (?,?,?,?,?,?)",
                     (user["clinic_id"], body.patient_id, body.kind, parse_date(body.due_date), body.note, now_utc()))
    return {"id": fid}


@app.post("/api/followups/{fid}/status")
def followup_status(fid: int, body: FollowupStatusIn, user: dict = Depends(current_user)):
    if body.status not in ("pendente", "feito", "ignorado"):
        raise HTTPException(422, "Status inválido")
    kinds = {"retorno": "Retorno", "pos_procedimento": "Pós-procedimento", "reativacao": "Reativação",
             "personalizado": "Lembrete"}
    with conn() as c:
        f = get_owned(c, "followups", fid, user["clinic_id"], "Lembrete")
        due = parse_date(body.due_date) or f["due_date"]
        c.execute("UPDATE followups SET status = ?, due_date = ?, done_at = ? WHERE id = ?",
                  (body.status, due, now_utc() if body.status != "pendente" else None, fid))
        if body.status == "feito":
            log(c, user["clinic_id"], f["patient_id"], user["id"], "retorno", f"{kinds[f['kind']]}: contato feito")
        elif body.due_date and due != f["due_date"]:
            log(c, user["clinic_id"], f["patient_id"], user["id"], "retorno",
                f"{kinds[f['kind']]} adiado para {fmt_br(due)}")
    return {"ok": True}


@app.get("/api/followups/overview")
def followups_overview(user: dict = Depends(current_user)):
    cid = user["clinic_id"]
    with conn() as c:
        s = clinic_settings(c, cid)
        today = local_now(s).date()
        tomorrow = today + timedelta(days=1)
        confirm = rows(c.execute(
            "SELECT a.*, p.name AS patient_name, p.phone AS patient_phone, pr.name AS procedure_name, "
            "pf.name AS professional_name FROM appointments a JOIN patients p ON p.id = a.patient_id "
            "LEFT JOIN procedures pr ON pr.id = a.procedure_id LEFT JOIN professionals pf ON pf.id = a.professional_id "
            "WHERE a.clinic_id = ? AND a.status = 'agendado' AND a.starts_at >= ? AND a.starts_at < ? "
            "ORDER BY a.starts_at", (cid, tomorrow.isoformat(), (tomorrow + timedelta(days=1)).isoformat())))
        followups = rows(c.execute(
            "SELECT f.*, p.name AS patient_name, p.phone AS patient_phone, pr.name AS procedure_name "
            "FROM followups f JOIN patients p ON p.id = f.patient_id LEFT JOIN treatments t ON t.id = f.treatment_id "
            "LEFT JOIN procedures pr ON pr.id = t.procedure_id "
            "WHERE f.clinic_id = ? AND f.status = 'pendente' AND f.due_date <= ? ORDER BY f.due_date",
            (cid, (today + timedelta(days=7)).isoformat())))

        year_start = f"{today.year}-01-01"
        birthdays = []
        for p in rows(c.execute(
                "SELECT p.id, p.name, p.phone, p.birth_date, "
                "(SELECT COUNT(*) FROM activities a WHERE a.patient_id = p.id AND a.kind = 'aniversario' "
                " AND a.created_at >= ?) AS sent "
                "FROM patients p WHERE p.clinic_id = ? AND p.birth_date IS NOT NULL AND p.stage != 'perdido'",
                (year_start, cid))):
            try:
                bd = date.fromisoformat(p["birth_date"])
            except ValueError:
                continue
            try:
                this_year = bd.replace(year=today.year)
            except ValueError:  # 29/02 em ano não bissexto
                this_year = date(today.year, 3, 1)
            if this_year < today - timedelta(days=1):  # já passou: olha o do ano que vem (virada de ano)
                try:
                    this_year = bd.replace(year=today.year + 1)
                except ValueError:
                    this_year = date(today.year + 1, 3, 1)
            delta = (this_year - today).days
            if delta <= 7:
                p["days"] = delta
                p["age"] = this_year.year - bd.year
                birthdays.append(p)
        birthdays.sort(key=lambda r: r["days"])

        cutoff = (today - timedelta(days=int(s.get("inactive_days") or 180))).isoformat()
        recent = (datetime.now(timezone.utc).replace(tzinfo=None) - timedelta(days=30)).isoformat(timespec="seconds")
        inactive = rows(c.execute(
            "SELECT p.id, p.name, p.phone, MAX(t.date) AS last_visit, "
            "(SELECT pr.name FROM treatments t2 LEFT JOIN procedures pr ON pr.id = t2.procedure_id "
            " WHERE t2.patient_id = p.id ORDER BY t2.date DESC LIMIT 1) AS procedure_name "
            "FROM patients p JOIN treatments t ON t.patient_id = p.id WHERE p.clinic_id = ? "
            "AND NOT EXISTS (SELECT 1 FROM appointments a WHERE a.patient_id = p.id AND a.starts_at >= ? "
            "  AND a.status IN ('agendado','confirmado')) "
            "AND NOT EXISTS (SELECT 1 FROM activities ac WHERE ac.patient_id = p.id AND ac.kind = 'reativacao' "
            "  AND ac.created_at >= ?) "
            "GROUP BY p.id, p.name, p.phone HAVING MAX(t.date) < ? ORDER BY MAX(t.date) DESC LIMIT 50",
            (cid, today.isoformat(), recent, cutoff)))
    return {"today": today.isoformat(), "confirm": confirm, "followups": followups,
            "birthdays": birthdays, "inactive": inactive}


# ---------------------------------------------------------------- painel / indicadores

@app.get("/api/dashboard")
def dashboard(month: str = "", user: dict = Depends(current_user)):
    cid = user["clinic_id"]
    with conn() as c:
        s = clinic_settings(c, cid)
        today = local_now(s).date()
        if not re.fullmatch(r"\d{4}-\d{2}", month or ""):
            month = today.strftime("%Y-%m")
        y, m = map(int, month.split("-"))
        start = date(y, m, 1)
        end = date(y + (m == 12), m % 12 + 1, 1)
        a, b = start.isoformat(), end.isoformat()

        leads = rows(c.execute("SELECT id, source, stage FROM patients WHERE clinic_id = ? AND created_at >= ? "
                               "AND created_at < ?", (cid, a, b)))
        appts = rows(c.execute("SELECT status, kind FROM appointments WHERE clinic_id = ? AND starts_at >= ? "
                               "AND starts_at < ?", (cid, a, b)))
        treat = rows(c.execute(
            "SELECT t.value, t.patient_id, pr.name AS procedure_name, p.source FROM treatments t "
            "JOIN patients p ON p.id = t.patient_id LEFT JOIN procedures pr ON pr.id = t.procedure_id "
            "WHERE t.clinic_id = ? AND t.date >= ? AND t.date < ?", (cid, a, b)))
        funnel = {k: 0 for k in STAGE_KEYS}
        for r in rows(c.execute("SELECT stage, COUNT(*) AS n FROM patients WHERE clinic_id = ? GROUP BY stage", (cid,))):
            funnel[r["stage"]] = r["n"]
        lost = rows(c.execute("SELECT COALESCE(lost_reason, 'Sem motivo') AS reason, COUNT(*) AS n FROM patients "
                              "WHERE clinic_id = ? AND stage = 'perdido' AND stage_changed_at >= ? AND stage_changed_at < ? "
                              "GROUP BY COALESCE(lost_reason, 'Sem motivo') ORDER BY n DESC", (cid, a, b)))
        today_appts = rows(c.execute(
            "SELECT a.id, a.starts_at, a.status, a.kind, p.id AS patient_id, p.name AS patient_name, "
            "pr.name AS procedure_name, pf.name AS professional_name FROM appointments a "
            "JOIN patients p ON p.id = a.patient_id LEFT JOIN procedures pr ON pr.id = a.procedure_id "
            "LEFT JOIN professionals pf ON pf.id = a.professional_id WHERE a.clinic_id = ? AND a.starts_at >= ? "
            "AND a.starts_at < ? AND a.status != 'cancelado' ORDER BY a.starts_at",
            (cid, today.isoformat(), (today + timedelta(days=1)).isoformat())))
        pending_fu = one(c.execute("SELECT COUNT(*) AS n FROM followups WHERE clinic_id = ? AND status = 'pendente' "
                                   "AND due_date <= ?", (cid, today.isoformat())))["n"]

    attended = sum(1 for r in appts if r["status"] == "compareceu")
    missed = sum(1 for r in appts if r["status"] == "faltou")
    revenue = sum(r["value"] for r in treat)
    closed = sum(1 for r in leads if r["stage"] == "fechado")

    by_source: dict = {}
    for r in leads:
        k = r["source"] or "Não informado"
        d = by_source.setdefault(k, {"source": k, "leads": 0, "closed": 0, "revenue": 0.0})
        d["leads"] += 1
        d["closed"] += r["stage"] == "fechado"
    for r in treat:
        k = r["source"] or "Não informado"
        d = by_source.setdefault(k, {"source": k, "leads": 0, "closed": 0, "revenue": 0.0})
        d["revenue"] += r["value"]
    by_proc: dict = {}
    for r in treat:
        k = r["procedure_name"] or "Outro"
        d = by_proc.setdefault(k, {"procedure": k, "count": 0, "revenue": 0.0})
        d["count"] += 1
        d["revenue"] += r["value"]

    return {
        "month": month,
        "kpis": {
            "new_leads": len(leads),
            "closed_from_leads": closed,
            "conversion": round(closed / len(leads) * 100, 1) if leads else 0,
            "appointments": sum(1 for r in appts if r["status"] != "cancelado"),
            "evaluations": sum(1 for r in appts if r["kind"] == "avaliacao" and r["status"] != "cancelado"),
            "attended": attended,
            "no_show_rate": round(missed / (attended + missed) * 100, 1) if attended + missed else 0,
            "missed": missed,
            "revenue": revenue,
            "procedures_done": len(treat),
            "avg_ticket": round(revenue / len({r["patient_id"] for r in treat}), 2) if treat else 0,
            "pending_followups": pending_fu,
        },
        "funnel": [{"key": k, "label": v, "count": funnel[k]} for k, v in STAGES],
        "by_source": sorted(by_source.values(), key=lambda r: (-r["revenue"], -r["leads"])),
        "by_procedure": sorted(by_proc.values(), key=lambda r: -r["revenue"]),
        "lost_reasons": lost,
        "today": today_appts,
    }


# ---------------------------------------------------------------- integração (site, chatbot, formulários)

class LeadIn(BaseModel):
    name: str = Field(min_length=1, max_length=160)
    phone: str | None = None
    email: str | None = None
    source: str | None = None
    campaign: str | None = None
    interest: str | None = None
    notes: str | None = None


@app.post("/api/public/leads")
def public_lead(body: LeadIn, request: Request):
    """Recebe leads de fora (chatbot de WhatsApp, site, formulário de anúncio). Autentica pela chave da clínica."""
    key = request.headers.get("x-api-key") or request.query_params.get("key")
    if not key:
        raise HTTPException(401, "Informe a chave da clínica (cabeçalho X-Api-Key)")
    with conn() as c:
        clinic = one(c.execute("SELECT id FROM clinics WHERE api_key = ?", (key,)))
        if not clinic:
            raise HTTPException(401, "Chave inválida")
        cid = clinic["id"]
        existing = _find_by_phone(c, cid, body.phone)
        text = "Novo contato pela integração" + (f" ({body.source})" if body.source else "") + \
               (f": {body.interest}" if body.interest else "") + (f". {body.notes}" if body.notes else "")
        if existing:
            log(c, cid, existing["id"], None, "integracao", text)
            p = one(c.execute("SELECT * FROM patients WHERE id = ?", (existing["id"],)))
            if p["stage"] == "perdido":
                c.execute("UPDATE patients SET stage = 'novo', stage_changed_at = ?, updated_at = ? WHERE id = ?",
                          (now_utc(), now_utc(), p["id"]))
                log(c, cid, p["id"], None, "etapa", "Lead perdido voltou a entrar em contato → Novo lead")
            return {"id": existing["id"], "created": False}
        now = now_utc()
        pid = insert(c, "INSERT INTO patients (clinic_id, name, phone, email, source, campaign, interest, notes, stage, "
                        "created_at, updated_at, stage_changed_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
                     (cid, body.name.strip(), body.phone, body.email, body.source, body.campaign, body.interest,
                      body.notes, "novo", now, now, now))
        log(c, cid, pid, None, "integracao", text)
    return {"id": pid, "created": True}


# ---------------------------------------------------------------- páginas

@app.middleware("http")
async def no_stale_assets(request: Request, call_next):
    """A interface (HTML/JS/CSS) é revalidada a cada acesso, para atualizações chegarem na hora."""
    resp = await call_next(request)
    if not request.url.path.startswith("/api/"):
        resp.headers["Cache-Control"] = "no-cache"
    return resp


@app.get("/health")
def health():
    return {"ok": True}


app.mount("/", StaticFiles(directory=str(BASE / "static"), html=True), name="static")
