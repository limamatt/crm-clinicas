"""Testes da API. Rodar: .venv\\Scripts\\python -m pytest -q"""
import os
import tempfile
from datetime import date, timedelta

_tmp = tempfile.mkdtemp()
os.environ["DB_PATH"] = os.path.join(_tmp, "test.db")
os.environ["UPLOAD_DIR"] = os.path.join(_tmp, "uploads")
os.environ.pop("DATABASE_URL", None)

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from app.main import app  # noqa: E402

PNG = (b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01\x08\x02\x00\x00\x00\x90wS\xde"
       b"\x00\x00\x00\x0cIDATx\x9cc\xf8\xff\xff?\x00\x05\xfe\x02\xfe\xa7\x35\x81\x84\x00\x00\x00\x00IEND\xaeB`\x82")


def new_clinic(name: str) -> TestClient:
    c = TestClient(app)
    c.__enter__()
    r = c.post("/api/auth/signup", json={"clinic_name": name, "name": "Admin " + name,
                                         "email": f"admin@{name.lower()}.test", "password": "segredo1"})
    assert r.status_code == 200, r.text
    return c


@pytest.fixture(scope="module")
def a():
    return new_clinic("Alfa")


@pytest.fixture(scope="module")
def b():
    return new_clinic("Beta")


def me(c):
    return c.get("/api/me").json()


def test_login_and_signup_duplicate(a):
    c = TestClient(app)
    assert c.get("/api/me").status_code == 401
    assert c.post("/api/auth/login", json={"email": "admin@alfa.test", "password": "errada"}).status_code == 401
    assert c.post("/api/auth/login", json={"email": "ADMIN@alfa.test", "password": "segredo1"}).status_code == 200
    assert c.get("/api/me").json()["user"]["role"] == "admin"
    r = c.post("/api/auth/signup", json={"clinic_name": "XX", "name": "X X", "email": "admin@alfa.test", "password": "segredo1"})
    assert r.status_code == 409


def test_starter_data(a):
    m = me(a)
    assert len(m["procedures"]) >= 5
    assert len(m["professionals"]) == 1
    assert [s["key"] for s in m["stages"]][0] == "novo"


def test_tenant_isolation(a, b):
    pid = a.post("/api/patients", json={"name": "Paciente da Alfa", "phone": "11 98888-0001"}).json()["id"]
    assert b.get(f"/api/patients/{pid}").status_code == 404
    assert b.put(f"/api/patients/{pid}", json={"name": "hack"}).status_code == 404
    assert b.post(f"/api/patients/{pid}/stage", json={"stage": "perdido"}).status_code == 404
    assert all(p["id"] != pid for p in b.get("/api/patients").json())
    # agendar paciente de outra clínica
    pro_b = me(b)["professionals"][0]["id"]
    r = b.post("/api/appointments", json={"patient_id": pid, "professional_id": pro_b, "starts_at": "2030-01-10T10:00"})
    assert r.status_code == 404
    # profissional de outra clínica
    pro_a = me(a)["professionals"][0]["id"]
    pid_b = b.post("/api/patients", json={"name": "Paciente da Beta"}).json()["id"]
    r = b.post("/api/appointments", json={"patient_id": pid_b, "professional_id": pro_a, "starts_at": "2030-01-10T10:00"})
    assert r.status_code == 404


def test_duplicate_phone(a):
    a.post("/api/patients", json={"name": "Dup Um", "phone": "(21) 97777-1234"})
    r = a.post("/api/patients", json={"name": "Dup Dois", "phone": "+55 21 977771234"})
    assert r.status_code == 409


def test_full_journey(a):
    m = me(a)
    pro = m["professionals"][0]["id"]
    botox = next(p for p in m["procedures"] if p["name"] == "Toxina botulínica")
    pid = a.post("/api/patients", json={"name": "Ana Jornada", "phone": "11 90000-0002", "source": "Instagram",
                                        "birth_date": date.today().isoformat()}).json()["id"]
    assert a.get(f"/api/patients/{pid}").json()["stage"] == "novo"

    # avaliação agendada → etapa "agendado"
    day = (date.today() + timedelta(days=1)).isoformat()
    r = a.post("/api/appointments", json={"patient_id": pid, "professional_id": pro, "kind": "avaliacao",
                                          "starts_at": f"{day}T10:00", "duration_min": 30})
    assert r.status_code == 200, r.text
    ev = r.json()["id"]
    assert a.get(f"/api/patients/{pid}").json()["stage"] == "agendado"

    # conflito de horário do mesmo profissional
    other = a.post("/api/patients", json={"name": "Outro"}).json()["id"]
    r = a.post("/api/appointments", json={"patient_id": other, "professional_id": pro, "starts_at": f"{day}T10:15"})
    assert r.status_code == 409
    # logo depois, sem sobreposição: ok
    r = a.post("/api/appointments", json={"patient_id": other, "professional_id": pro, "starts_at": f"{day}T10:30",
                                          "duration_min": 30})
    assert r.status_code == 200

    # aparece em "confirmar amanhã"
    ov = a.get("/api/followups/overview").json()
    assert any(x["id"] == ev for x in ov["confirm"])
    assert any(x["id"] == pid for x in ov["birthdays"])

    # compareceu à avaliação → "avaliado"
    assert a.post(f"/api/appointments/{ev}/status", json={"status": "compareceu"}).status_code == 200
    assert a.get(f"/api/patients/{pid}").json()["stage"] == "avaliado"

    # procedimento: compareceu cria registro, retornos e fecha o lead
    r = a.post("/api/appointments", json={"patient_id": pid, "professional_id": pro, "procedure_id": botox["id"],
                                          "starts_at": f"{day}T14:00"})
    ap = r.json()["id"]
    a.post(f"/api/appointments/{ap}/status", json={"status": "compareceu"})
    p = a.get(f"/api/patients/{pid}").json()
    assert p["stage"] == "fechado"
    assert len(p["treatments"]) == 1 and p["treatments"][0]["value"] == botox["price"]
    kinds = {f["kind"]: f["due_date"] for f in p["followups"]}
    assert kinds["retorno"] == (date.fromisoformat(day) + timedelta(days=botox["return_days"])).isoformat()
    assert "pos_procedimento" in kinds

    # desfazer presença remove registro e lembretes pendentes
    a.post(f"/api/appointments/{ap}/status", json={"status": "faltou"})
    p = a.get(f"/api/patients/{pid}").json()
    assert p["treatments"] == [] and p["followups"] == []

    # painel do mês do atendimento
    a.post(f"/api/appointments/{ap}/status", json={"status": "compareceu"})
    d = a.get(f"/api/dashboard?month={day[:7]}").json()
    assert d["kpis"]["revenue"] >= botox["price"]
    assert any(s["source"] == "Instagram" for s in d["by_source"])


def test_lost_and_funnel(a):
    pid = a.post("/api/patients", json={"name": "Lead Perdido"}).json()["id"]
    a.post(f"/api/patients/{pid}/stage", json={"stage": "perdido", "lost_reason": "Preço"})
    p = a.get(f"/api/patients/{pid}").json()
    assert p["stage"] == "perdido" and p["lost_reason"] == "Preço"
    assert any(x["id"] == pid for x in a.get("/api/patients?view=funnel").json())
    assert a.post(f"/api/patients/{pid}/stage", json={"stage": "xyz"}).status_code == 422


def test_public_lead(a):
    key = a.get("/api/settings/api-key").json()["api_key"]
    c = TestClient(app)
    assert c.post("/api/public/leads", json={"name": "Sem chave"}).status_code == 401
    assert c.post("/api/public/leads", json={"name": "X"}, headers={"X-Api-Key": "errada"}).status_code == 401
    r = c.post("/api/public/leads", json={"name": "Lead Bot", "phone": "11955554444", "source": "WhatsApp",
                                         "interest": "Botox"}, headers={"X-Api-Key": key}).json()
    assert r["created"]
    r2 = c.post("/api/public/leads", json={"name": "Lead Bot", "phone": "+55 (11) 95555-4444"},
                headers={"X-Api-Key": key}).json()
    assert not r2["created"] and r2["id"] == r["id"]
    acts = a.get(f"/api/patients/{r['id']}").json()["activities"]
    assert sum(1 for x in acts if x["kind"] == "integracao") == 2


def test_photos_isolated(a, b):
    pid = a.post("/api/patients", json={"name": "Foto Paciente"}).json()["id"]
    r = a.post(f"/api/patients/{pid}/photos", files={"file": ("x.png", PNG, "image/png")}, data={"label": "antes"})
    assert r.status_code == 200, r.text
    ph = r.json()["id"]
    assert a.get(f"/api/photos/{ph}").content == PNG
    assert b.get(f"/api/photos/{ph}").status_code == 404
    assert TestClient(app).get(f"/api/photos/{ph}").status_code == 401
    r = a.post(f"/api/patients/{pid}/photos", files={"file": ("x.txt", b"oi", "text/plain")})
    assert r.status_code == 422


def test_roles_and_delete(a):
    r = a.post("/api/users", json={"name": "Recepção", "email": "rec@alfa.test", "role": "recepcao", "password": "123456"})
    assert r.status_code == 200
    rec = TestClient(app)
    rec.post("/api/auth/login", json={"email": "rec@alfa.test", "password": "123456"})
    assert rec.get("/api/me").status_code == 200
    assert rec.put("/api/settings", json={"inactive_days": 90}).status_code == 403
    assert rec.get("/api/users").status_code == 403
    pid = rec.post("/api/patients", json={"name": "Apagar"}).json()["id"]
    assert rec.delete(f"/api/patients/{pid}").status_code == 403
    assert a.delete(f"/api/patients/{pid}").status_code == 200
    assert a.get(f"/api/patients/{pid}").status_code == 404
    # desativar acesso derruba a sessão
    uid = r.json()["id"]
    a.put(f"/api/users/{uid}", json={"name": "Recepção", "email": "rec@alfa.test", "role": "recepcao", "active": False})
    assert rec.get("/api/me").status_code == 401


def test_inactive_patients(a):
    m = me(a)
    proc = m["procedures"][0]["id"]
    pid = a.post("/api/patients", json={"name": "Sumido"}).json()["id"]
    old = (date.today() - timedelta(days=400)).isoformat()
    a.post("/api/treatments", json={"patient_id": pid, "procedure_id": proc, "date": old})
    ov = a.get("/api/followups/overview").json()
    assert any(x["id"] == pid for x in ov["inactive"])
    a.post(f"/api/patients/{pid}/notes", json={"kind": "reativacao", "text": "enviada"})
    ov = a.get("/api/followups/overview").json()
    assert not any(x["id"] == pid for x in ov["inactive"])
